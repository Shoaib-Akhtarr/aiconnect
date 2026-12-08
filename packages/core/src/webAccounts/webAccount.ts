// What the client needs of each account a visitor signs in to on the page: its sign in page, the trade of
// the code it sends back for a credential, the chat session that credential opens, and how the
// credential is given up at sign out.

import type { ProviderSession } from '../types.ts';
import type { HttpFetch } from './openAiCompatibleSession.ts';
import type { PlanAccess } from './tensorPassPlan.ts';
import type { WebAccountId, WebAccountStore, WebCredential } from './webAccountStore.ts';

// The name of each account as the connect window and the chat show it.
export const WEB_ACCOUNT_NAMES: Record<WebAccountId, string> = { tensorpass: 'TensorPass', openrouter: 'OpenRouter' };

export interface AuthorizeRequest {
  redirectUri: string;
  state: string;
  challenge: string;
}

export interface CodeExchange {
  code: string;
  verifier: string;
  redirectUri: string;
  // Aborted when the sign in ends before the trade does, which stops its request.
  signal?: AbortSignal;
}

export interface WebAccount {
  id: WebAccountId;
  // The account's name as the connect window and the chat show it.
  name: string;
  model: string;
  authorizeUrl(request: AuthorizeRequest): string;
  exchange(request: CodeExchange): Promise<WebCredential>;
  // `onSignedOut` runs when the credential stops opening the account.
  session(store: WebAccountStore, onSignedOut: () => void): ProviderSession;
  // The plan of an account that sells one, TensorPass's, for the chat's offer to subscribe.
  plan?(store: WebAccountStore, onSignedOut: () => void): PlanAccess;
  revoke(credential: WebCredential): Promise<void>;
}

export interface WebAccountContext {
  fetch?: HttpFetch;
}

// A reply's JSON body, or an empty object for a body that is not JSON.
export async function jsonOf(response: Response): Promise<Record<string, unknown>> {
  return await response.json().catch(() => ({})) as Record<string, unknown>;
}

// The reason a token endpoint gives, OAuth's `error_description` or the gateway's `error.message`.
export function replyMessage(body: Record<string, unknown>, fallback: string): string {
  const described = body.error_description;
  const nested = (body.error as { message?: unknown } | undefined)?.message;
  if (typeof described === 'string') {
    return described;
  }
  return typeof nested === 'string' ? nested : fallback;
}
