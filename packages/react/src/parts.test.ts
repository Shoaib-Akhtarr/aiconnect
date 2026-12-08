// The public entry of the conversation parts, read from its sources: Node runs the .ts files as they are,
// and the hook below compiles the JSX of the .tsx ones with esbuild. The hook also keeps the address of
// every module the entry loads, which the last test reads.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AiConnect } from '@tensorpass/aiconnect';
import { builtInModuleMessages } from './moduleMessages.ts';
import type { PartsProviderProps } from './parts.ts';
import type { ChatTurn } from './useAiChat.ts';

const loaded: string[] = [];

registerHooks({
  load(url, context, nextLoad) {
    loaded.push(url);
    if (!url.endsWith('.tsx')) {
      return nextLoad(url, context);
    }
    const source = readFileSync(fileURLToPath(url), 'utf8');
    const { code } = transformSync(source, { loader: 'tsx', jsx: 'automatic', format: 'esm' });
    return { format: 'module', source: code, shortCircuit: true };
  },
});

const parts = await import('./parts.ts');
const loadedByParts = [...loaded];
const { AiConnectProvider } = await import('./AiConnectProvider.tsx');

const NO_ACTION = () => undefined;
const NO_LINKS = () => false;

// A question box, then a turn that is still thinking and that the visitor stopped.
function conversation(busy: boolean): ReactNode[] {
  const turn: ChatTurn = { question: 'Which book next?', answer: '', tools: [] };
  return [
    createElement(parts.Composer, {
      key: 'composer', busy, placeholder: 'Ask', onSend: NO_ACTION, onStop: NO_ACTION, fieldRef: { current: null },
    }),
    createElement(parts.TurnBody, {
      key: 'turn', turn, live: true, stopped: true, view: {}, linkAllowed: NO_LINKS, attachments: [],
    }),
  ];
}

function hostPage(props: Omit<PartsProviderProps, 'children'>, busy = false): string {
  return renderToStaticMarkup(createElement(parts.PartsProvider, { ...props, children: conversation(busy) }));
}

test('PartsProvider gives the question box and a turn the words of the language, with no client', () => {
  for (const locale of ['en', 'he'] as const) {
    const copy = builtInModuleMessages[locale];
    const page = hostPage({ locale });
    assert.ok(page.includes(`aria-label="${copy.send}"`), page);
    assert.ok(page.includes(copy.thinking) && page.includes(copy.stopped), page);
    assert.ok(hostPage({ locale }, true).includes(copy.stop));
  }
  assert.match(hostPage({ locale: 'en' }), /^<div class="aic-module aic-parts" dir="ltr">.*aria-label="Send"/);
  assert.match(hostPage({ locale: 'he' }), /^<div class="aic-module aic-parts" dir="rtl">/);
  assert.notEqual(builtInModuleMessages.he.send, builtInModuleMessages.en.send);
});

test('PartsProvider answers in English without a language, and a host\'s word replaces the built in one', () => {
  const page = hostPage({ moduleMessages: { send: 'Go' }, className: 'wallet-chat' });
  assert.match(page, /^<div class="aic-module aic-parts wallet-chat" dir="ltr">/);
  assert.ok(page.includes('aria-label="Go"') && page.includes('Thinking'), page);
});

test('AiConnectProvider gives the parts the same words, so the modules draw them as before', () => {
  // The provider reads the client's state and listens to it, which is all this client has.
  const client = { state: { status: 'checking' }, subscribe: () => NO_ACTION } as unknown as AiConnect;
  const page = renderToStaticMarkup(
    createElement(AiConnectProvider, { client, locale: 'he', children: conversation(false) }),
  );
  assert.ok(page.includes(`aria-label="${builtInModuleMessages.he.send}"`), page);
  assert.ok(page.includes(builtInModuleMessages.he.thinking), page);
});

test('each item of a list in the answer takes the direction of its own words, so its marker stands beside it', () => {
  const text = 'Three calm reads:\n\n1. Piranesi\n2. פירנזי\n\n- short\n- slow';
  const answer = createElement(parts.AnswerText, { text, streaming: false, linkAllowed: NO_LINKS });
  const page = renderToStaticMarkup(createElement(parts.PartsProvider, { locale: 'he', children: answer }));
  assert.match(page, /^<div class="aic-module aic-parts" dir="rtl">/);
  assert.match(page, /<ol start="1"><li dir="auto">Piranesi<\/li><li dir="auto">פירנזי<\/li><\/ol>/);
  assert.match(page, /<ul><li dir="auto">short<\/li><li dir="auto">slow<\/li><\/ul>/);
});

test('the entry exports the parts a host draws, and nothing else at run time', () => {
  assert.deepEqual(Object.keys(parts).sort(), [
    'AnswerText', 'AttachButton', 'AttachmentChip', 'Composer', 'ComposerAttachments', 'DropZone', 'Lightbox',
    'PartsProvider', 'QuestionAttachments', 'ToolActivityList', 'TurnBody', 'useAttachments',
  ]);
});

test('the entry loads none of the modules that need a client', () => {
  const needsClient = ['/AiConnectProvider.tsx', '/useAiChat.ts', '/ConnectModal.tsx', '/useModuleChat.ts'];
  const found = loadedByParts.filter((url) => needsClient.some((name) => url.endsWith(name)));
  assert.deepEqual(found, []);
  assert.ok(loadedByParts.some((url) => url.endsWith('/modules/parts/Composer.tsx')));
});
