// The files of a question, read from the hook itself: `useAttachments.ts` runs as a plain function on stand-ins of
// React's state and of `useModuleCopy`, with no render between its calls, as when files are added and read faster
// than the page renders.

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import type { AttachmentPolicy } from '@tensorpass/aiconnect/attachments';
import type { AttachmentItem } from './attachmentList.ts';
import { fileSize } from './fileSize.ts';

// The hook's state: its reducer, its ref and its note, in the order of the hook.
interface HookCells {
  values: unknown[];
  copy: unknown;
}
const cells: HookCells = { values: [], copy: null };
Object.assign(globalThis, { attachmentsTestCells: cells });

const reactStandIn = `
const cells = globalThis.attachmentsTestCells;
function cell(initial) {
  const index = cells.values.length;
  cells.values.push(initial);
  return index;
}
export function useReducer(reducer, initial) {
  const index = cell(initial);
  return [initial, (action) => { cells.values[index] = reducer(cells.values[index], action); }];
}
export function useState(initial) {
  const index = cell(initial);
  return [initial, (next) => { cells.values[index] = next; }];
}
export function useRef(initial) {
  const ref = { current: initial };
  cell(ref);
  return ref;
}
export function useCallback(callback) {
  return callback;
}
// No render happens between the calls, so no effect runs.
export function useEffect() {}
`;
const copyStandIn = 'export function useModuleCopy() { return globalThis.attachmentsTestCells.copy; }';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/useAttachments.ts')) {
      if (specifier === 'react') {
        return { url: `data:text/javascript,${encodeURIComponent(reactStandIn)}`, shortCircuit: true };
      }
      if (specifier === '../../../ModuleCopyContext.ts') {
        return { url: `data:text/javascript,${encodeURIComponent(copyStandIn)}`, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

const { useAttachments } = await import('./useAttachments.ts');
const { builtInModuleMessages } = await import('../../../moduleMessages.ts');
const copy = builtInModuleMessages.en;

// Empties the hook's cells and gives it the English copy.
function openComposer(): void {
  cells.values = [];
  cells.copy = { locale: 'en', moduleMessages: copy };
}

// The hook of a composer under the policy, with the list and the note as the next render would show them.
function useComposerFiles(policy: AttachmentPolicy) {
  openComposer();
  const files = useAttachments(policy);
  return { files, items: () => cells.values[0] as AttachmentItem[], note: () => cells.values[2] as string | null };
}

// The reads of the files' text the hook started.
const reads: Promise<string>[] = [];

// A text file of the given size, which takes about four thirds of it on the way to the model.
function textFile(name: string, size: number, read?: () => Promise<string>): File {
  const file = new File(['a'.repeat(size)], name, { type: 'text/plain' });
  const text = read ?? file.text.bind(file);
  file.text = () => {
    const pending = text();
    reads.push(pending);
    return pending;
  };
  return file;
}

// A text file whose read fails.
function unreadableFile(name: string): File {
  return textFile(name, 10, () => Promise.reject(new Error('read failed')));
}

// Resolves once every read the hook started has ended and the hook has written its outcome.
async function readsEnded(): Promise<void> {
  await Promise.allSettled(reads);
  await new Promise((resolve) => setTimeout(resolve, 0));
}

test('files read at the same time count each other\'s bytes against maxBytes', async () => {
  const { files, items, note } = useComposerFiles({ maxBytes: 500_000 });
  files.add([textFile('a.txt', 300_000)]);
  files.add([textFile('b.txt', 300_000)]);
  await readsEnded();
  assert.deepEqual(items().map((item) => item.name), ['a.txt']);
  assert.equal(note(), copy.attachRefusedSize.replaceAll('{size}', fileSize(500_000, 'en')));
});

test('files added before a render count against maxFiles', () => {
  const { files, items, note } = useComposerFiles({ maxFiles: 1 });
  files.add([textFile('a.txt', 10)]);
  files.add([textFile('b.txt', 10)]);
  assert.deepEqual(items().map((item) => item.name), ['a.txt']);
  assert.equal(note(), copy.attachRefusedCount.replaceAll('{count}', '1'));
});

test('a file removed while it is read leaves no note, and a held file that fails to read leaves one', async () => {
  const { files, items, note } = useComposerFiles({ maxBytes: 100_000 });
  files.add([textFile('big.txt', 300_000), unreadableFile('broken.txt')]);
  const [big, broken] = items();
  files.remove(big.id);
  files.remove(broken.id);
  await readsEnded();
  assert.deepEqual(items(), []);
  assert.equal(note(), null);
  files.add([unreadableFile('broken.txt')]);
  await readsEnded();
  assert.deepEqual(items(), []);
  assert.equal(note(), copy.attachRefusedType);
});
