// The files of the question being written: added from a drop, a paste or the attach button, checked against
// the site's policy, read in the page, and taken out of the list when the visitor removes them or the
// question is sent. A file the policy refuses leaves a note saying why, in the module's language.

import { useCallback, useReducer, useRef, useState } from 'react';
import {
  checkAttachment, DEFAULT_MAX_ATTACHMENT_BYTES, DEFAULT_MAX_ATTACHMENTS, prepareAttachment,
  UnreadableFileError,
} from '@tensorpass/aiconnect/attachments';
import type { AttachmentPolicy, AttachmentRefusal } from '@tensorpass/aiconnect/attachments';
import { useModuleCopy } from '../../../ModuleCopyContext.ts';
import type { ModuleMessages } from '../../../messages.ts';
import {
  attachmentList, createAttachmentTracker, readyAttachments, stillReading,
} from './attachmentList.ts';
import type { AttachmentItem, AttachmentTracker } from './attachmentList.ts';
import { fileSize } from './fileSize.ts';

function refusalText(refusal: AttachmentRefusal, policy: AttachmentPolicy, copy: ModuleMessages, locale: string) {
  switch (refusal) {
    case 'type':
      return copy.attachRefusedType;
    case 'count':
      return copy.attachRefusedCount.replaceAll('{count}', String(policy.maxFiles ?? DEFAULT_MAX_ATTACHMENTS));
    case 'size': {
      const cap = fileSize(policy.maxBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES, locale);
      return copy.attachRefusedSize.replaceAll('{size}', cap);
    }
  }
}

export function useAttachments(policy: AttachmentPolicy | undefined) {
  const { moduleMessages, locale } = useModuleCopy();
  const [items, dispatch] = useReducer(attachmentList, []);
  const trackerRef = useRef<AttachmentTracker | null>(null);
  const tracker = useCallback(() => (trackerRef.current ??= createAttachmentTracker(dispatch)), []);
  const [note, setNote] = useState<string | null>(null);

  const read = useCallback(async (file: File, item: AttachmentItem, mediaType: string, rules: AttachmentPolicy) => {
    try {
      const prepared = await prepareAttachment(file, item.kind, mediaType);
      if (tracker().finish(item.id, prepared, rules) === 'overSize') {
        setNote(refusalText('size', rules, moduleMessages, locale));
      }
    } catch (error) {
      if (tracker().fail(item.id)) {
        setNote(error instanceof UnreadableFileError
          ? moduleMessages.attachUnreadable.replaceAll('{name}', file.name)
          : moduleMessages.attachRefusedType);
      }
    }
  }, [moduleMessages, locale, tracker]);

  const add = useCallback((files: File[]) => {
    if (!policy) {
      return;
    }
    setNote(null);
    for (const file of files) {
      const check = checkAttachment(file, policy, tracker().current().length);
      if (!check.ok) {
        setNote(refusalText(check.refusal, policy, moduleMessages, locale));
        continue;
      }
      const item = { id: crypto.randomUUID(), name: file.name, size: file.size, kind: check.kind, prepared: null };
      tracker().apply({ type: 'add', item });
      void read(file, item, check.mediaType, policy);
    }
  }, [policy, moduleMessages, locale, read, tracker]);

  const remove = useCallback((id: string) => {
    setNote(null);
    tracker().apply({ type: 'remove', id });
  }, [tracker]);

  const clear = useCallback(() => {
    setNote(null);
    tracker().apply({ type: 'clear' });
  }, [tracker]);

  return {
    policy, items, note, add, remove, clear, ready: readyAttachments(items), reading: stillReading(items),
  };
}

export type Attachments = ReturnType<typeof useAttachments>;
