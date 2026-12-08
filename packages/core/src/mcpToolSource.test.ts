import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { McpServer as ModernMcpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { McpToolSource } from './mcpToolSource.ts';
import { runConversation } from './toolLoop.ts';
import type { ChatRequest, ProviderSession } from './types.ts';

// A site's MCP server that fails its first request, as a server still starting does.
function serverFailingOnce() {
  let failed = false;
  return createServer(async (request, response) => {
    if (!failed) {
      failed = true;
      response.writeHead(503).end();
      return;
    }
    const server = new McpServer({ name: 'bookshop', version: '1.0.0' });
    server.registerTool('search', { description: 'Search the catalog' }, async () => ({ content: [] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
}

// A server of the 2026-07-28 revision only, as Mastra's `MCPServer` serves its tools: a 2025
// handshake gets the unsupported version error.
function modernOnlyServer() {
  const handler = createMcpHandler(() => {
    const server = new ModernMcpServer({ name: 'bookshop', version: '1.0.0' });
    server.registerTool('search', { description: 'Search the catalog' }, async () => ({
      content: [{ type: 'text', text: '[{"title":"Piranesi"}]' }],
    }));
    return server;
  }, { legacy: 'reject' });
  return createServer(toNodeHandler(handler));
}

// A server whose account tool only a signed in visitor sees, the login being a bearer token.
function serverWithAccountTool() {
  return createServer(async (request, response) => {
    const signedIn = request.headers.authorization === 'Bearer session-token';
    const server = new McpServer({ name: 'bookshop', version: '1.0.0' });
    server.registerTool('search', { description: 'Search the catalog' }, async () => ({ content: [] }));
    if (signedIn) {
      server.registerTool('list_my_orders', { description: 'The visitor\'s orders' }, async () => ({ content: [] }));
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
}

// A server that keeps a session per client, and forgets them all when it restarts, as a redeployed server does.
// A request with a session it does not hold gets 404, as the Streamable HTTP transport says.
function serverWithSessions() {
  const sessions = new Map<string, StreamableHTTPServerTransport>();
  let calls = 0;
  const http = createServer(async (request, response) => {
    const id = request.headers['mcp-session-id'];
    const known = typeof id === 'string' ? sessions.get(id) : undefined;
    if (known) {
      await known.handleRequest(request, response);
      return;
    }
    if (id !== undefined) {
      response.writeHead(404).end();
      return;
    }
    const server = new McpServer({ name: 'bookshop', version: '1.0.0' });
    server.registerTool('search', { description: 'Search the catalog' }, async () => {
      calls += 1;
      return { content: [{ type: 'text', text: `[{"title":"Piranesi"}] ${calls}` }] };
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (sessionId) => {
        sessions.set(sessionId, transport);
      },
    });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
  return { http, restart: () => sessions.clear(), sessions };
}

// A server whose tool never answers, as a tool stuck on a slow backend does.
function serverWithHangingTool() {
  return createServer(async (request, response) => {
    const server = new McpServer({ name: 'bookshop', version: '1.0.0' });
    server.registerTool('search', { description: 'Search the catalog' }, () => new Promise<never>(() => {}));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
}

async function listening(http: Server, context: { after: (fn: () => void) => void }): Promise<string> {
  http.listen(0, '127.0.0.1');
  context.after(() => {
    http.closeAllConnections();
    http.close();
  });
  await once(http, 'listening');
  return `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
}

test('a failed read of the tools lets the next call try again', async (context) => {
  const source = new McpToolSource(await listening(serverFailingOnce(), context));
  await assert.rejects(source.listTools());
  assert.deepEqual((await source.listTools()).map((tool) => tool.name), ['search']);
});

test('the tools of a server that serves only the 2026-07-28 revision are read and called', async (context) => {
  const source = new McpToolSource(await listening(modernOnlyServer(), context));
  assert.deepEqual((await source.listTools()).map((tool) => tool.name), ['search']);
  assert.equal(await source.callTool('search', {}), '[{"title":"Piranesi"}]');
});

test('a source given a fetch sends the site\'s login with each request', async (context) => {
  const url = await listening(serverWithAccountTool(), context);
  const signedIn = new McpToolSource(url, 'bookshop', {
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('authorization', 'Bearer session-token');
      return fetch(input, { ...init, headers });
    },
  });
  assert.deepEqual((await signedIn.listTools()).map((tool) => tool.name), ['search', 'list_my_orders']);
  assert.deepEqual((await new McpToolSource(url).listTools()).map((tool) => tool.name), ['search']);
});

// A session that answers each question in text and keeps the tools each request offered.
function answeringSession(): ProviderSession & { offered: string[][] } {
  const offered: string[][] = [];
  return {
    providerId: 'test',
    model: 'test',
    offered,
    chat: async (request: ChatRequest) => {
      offered.push((request.tools ?? []).map((tool) => tool.name));
      return { message: { role: 'assistant', content: 'Here.' }, finishReason: 'stop', model: 'test' };
    },
  };
}

test('a question after the visitor signs in is offered the tools of their account', async (context) => {
  let signedIn = false;
  let lists = 0;
  const source = new McpToolSource(await listening(serverWithAccountTool(), context), 'bookshop', {
    fetch: (input, init) => {
      lists += String(init?.body).includes('"tools/list"') ? 1 : 0;
      const headers = new Headers(init?.headers);
      if (signedIn) {
        headers.set('authorization', 'Bearer session-token');
      }
      return fetch(input, { ...init, headers });
    },
  });
  const session = answeringSession();
  const ask = () => runConversation({ session, tools: source, messages: [{ role: 'user', content: 'my orders' }] });
  await ask();
  signedIn = true;
  await ask();
  assert.deepEqual(session.offered, [['search'], ['search', 'list_my_orders']]);
  assert.equal(lists, 2);
});

test('a call after the server ended the session opens a new one and goes through', async (context) => {
  const { http, restart, sessions } = serverWithSessions();
  const source = new McpToolSource(await listening(http, context));
  assert.deepEqual((await source.listTools()).map((tool) => tool.name), ['search']);
  assert.equal(await source.callTool('search', {}), '[{"title":"Piranesi"}] 1');
  restart();
  assert.equal(await source.callTool('search', {}), '[{"title":"Piranesi"}] 2');
  assert.equal(sessions.size, 1);
  assert.equal(await source.callTool('search', {}), '[{"title":"Piranesi"}] 3');
});

test('the connection of an ended session is closed, so its event stream does not stay open', async (context) => {
  const { http, restart } = serverWithSessions();
  const streams: AbortSignal[] = [];
  const source = new McpToolSource(await listening(http, context), 'bookshop', {
    fetch: (input, init) => {
      if (init?.method === 'GET' && init.signal) {
        streams.push(init.signal);
      }
      return fetch(input, init);
    },
  });
  await source.callTool('search', {});
  restart();
  await source.callTool('search', {});
  assert.equal(streams.length, 2);
  assert.equal(streams[0].aborted, true);
  assert.equal(streams[1].aborted, false);
});

test('calls made at once after the server ended the session share one new session', async (context) => {
  const { http, restart, sessions } = serverWithSessions();
  const source = new McpToolSource(await listening(http, context));
  await source.listTools();
  restart();
  const results = await Promise.all([source.callTool('search', {}), source.callTool('search', {})]);
  assert.deepEqual(results.toSorted(), ['[{"title":"Piranesi"}] 1', '[{"title":"Piranesi"}] 2']);
  assert.equal(sessions.size, 1);
});

test('a 404 from a server that holds no session is not sent again', async (context) => {
  let calls = 0;
  const http = createServer(async (request, response) => {
    const body = await new Response(request as unknown as ReadableStream).text();
    if (body.includes('"tools/call"')) {
      calls += 1;
      response.writeHead(404).end();
      return;
    }
    const server = new McpServer({ name: 'bookshop', version: '1.0.0' });
    server.registerTool('search', { description: 'Search the catalog' }, async () => ({ content: [] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(request, response, body ? JSON.parse(body) : undefined);
  });
  const source = new McpToolSource(await listening(http, context));
  await source.listTools();
  await assert.rejects(source.callTool('search', {}), { status: 404 });
  assert.equal(calls, 1);
});

// Without the signal, the call would wait for the client's timeout of 60 seconds, past this test's own.
test('a call whose signal aborts rejects at once', { timeout: 10_000 }, async (context) => {
  const source = new McpToolSource(await listening(serverWithHangingTool(), context));
  await source.listTools();
  const controller = new AbortController();
  const call = source.callTool('search', {}, { signal: controller.signal });
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(call, /aborted/);
});
