// The site's tools, read from its own MCP server. The same server is the connector users add in
// Claude or ChatGPT, so one tool catalog serves the in page AI mode and the provider apps. The client
// asks the server which protocol revision it serves: a server of the 2026-07-28 revision, such as a
// Mastra `MCPServer`, answers in it, and a server of the 2025 revisions gets the 2025 handshake.
// A request from the page carries the site's cookies, so a site whose login is a cookie needs no
// option. A site whose login is a token the page sends itself, such as `Authorization: Bearer`,
// passes `fetch`, which adds it to each request. A server that ended the session the client holds, as a
// restarted server does, gets a new one: the request it refused is sent once more in that session, and
// the old connection is closed once its requests settle, so its event stream does not stay open.

import { Client, SdkHttpError, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { toolError } from './toolError.ts';
import type { ToolCallOptions, ToolDefinition, ToolSource } from './types.ts';

// The fetch the client sends its requests with, called with the server's address and the request.
export type McpFetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

export interface McpToolSourceOptions {
  fetch?: McpFetch;
}

// The status a server of the Streamable HTTP transport answers a request with when it no longer holds its session.
const SESSION_NOT_FOUND = 404;

// A connection to the server, with whether the server gave it a session and the count of its requests
// still running. Once the server ended its session, the connection is closed when that count reaches zero.
interface Connection {
  client: Client;
  hasSession: boolean;
  running: number;
  ended: boolean;
}

// Whether the server refused the request for its session: the connection held one, and the answer was 404.
// The session is read from the connection, since a client already closed by a request made at the same
// time no longer holds its transport.
function sessionEnded(connection: Connection, error: unknown): boolean {
  return error instanceof SdkHttpError && error.status === SESSION_NOT_FOUND && connection.hasSession;
}

// Closing ends the connection's event stream, which a browser on HTTP/1.1 counts among its 6 connections
// to one site. A failure to close a connection the server already forgot leaves nothing for the page to do.
function closeIfDone(connection: Connection): void {
  if (connection.ended && connection.running === 0) {
    connection.client.close().catch(() => {});
  }
}

// Marks the connection whose session the server ended. Requests made at once each see the 404, and the
// first one marks it, so the connection is closed once.
function endConnection(connection: Connection): void {
  if (connection.ended) {
    return;
  }
  connection.ended = true;
  closeIfDone(connection);
}

interface TextContent {
  type: string;
  text?: string;
}

export class McpToolSource implements ToolSource {
  private readonly url: URL;
  private readonly clientName: string;
  private readonly fetch: McpFetch | undefined;
  private connection: Promise<Connection> | null = null;
  private definitions: Promise<ToolDefinition[]> | null = null;

  constructor(url: string | URL, clientName = 'aiconnect', options: McpToolSourceOptions = {}) {
    this.url = new URL(url, globalThis.location?.href);
    this.clientName = clientName;
    this.fetch = options.fetch;
  }

  // The connection and the catalog are kept once read. A failed attempt is forgotten, so the next
  // call asks the server again.
  private connected(): Promise<Connection> {
    this.connection ??= this.connect().catch((error: unknown) => {
      this.connection = null;
      throw error;
    });
    return this.connection;
  }

  private async connect(): Promise<Connection> {
    const client = new Client({ name: this.clientName, version: '0.1.0' }, { versionNegotiation: { mode: 'auto' } });
    await client.connect(new StreamableHTTPClientTransport(this.url, { fetch: this.fetch }));
    return { client, hasSession: Boolean(client.transport?.sessionId), running: 0, ended: false };
  }

  // Runs a request on the connection. A request the server refused for its session drops that connection, as the
  // transport asks a client to start a new session then, and runs once more on a new one. Requests made at once
  // that get the same 404 share that new connection. A request whose answer a restart cut gets no 404: it fails
  // at the client's timeout of 60 seconds, and the dropped connection is closed once it has.
  private async request<T>(send: (client: Client) => Promise<T>): Promise<T> {
    const current = this.connected();
    const connection = await current;
    try {
      return await this.runOn(connection, send);
    } catch (error) {
      if (!sessionEnded(connection, error)) {
        throw error;
      }
      if (this.connection === current) {
        this.connection = null;
      }
      endConnection(connection);
      return this.runOn(await this.connected(), send);
    }
  }

  private async runOn<T>(connection: Connection, send: (client: Client) => Promise<T>): Promise<T> {
    connection.running += 1;
    try {
      return await send(connection.client);
    } finally {
      connection.running -= 1;
      closeIfDone(connection);
    }
  }

  listTools(): Promise<ToolDefinition[]> {
    this.definitions ??= this.readTools().catch((error: unknown) => {
      this.definitions = null;
      throw error;
    });
    return this.definitions;
  }

  private async readTools(): Promise<ToolDefinition[]> {
    const { tools } = await this.request((client) => client.listTools());
    return tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? '',
      inputSchema: tool.inputSchema,
    }));
  }

  // A stopped answer aborts the call's request, which rejects at once in place of the client's timeout.
  async callTool(name: string, args: Record<string, unknown>, { signal }: ToolCallOptions = {}): Promise<string> {
    const result = await this.request((client) => client.callTool({ name, arguments: args }, { signal }));
    const text = (result.content as TextContent[])
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n');
    return result.isError ? toolError(text) : text;
  }
}
