// The files of the question being written: added from a drop, a paste or the attach button, checked against
// the site's policy, read in the page, and taken out of the list when the visitor removes them or the
// question is sent. A file the policy refuses leaves a note saying why, in the module's language.

import { useCallback, useReducer, useRef, useState } from 'react';
import {
  checkAttachment, DEFAULT_MAX_ATTACHMENT_BYTES, DEFAULT_MAX_ATTACHMENTS, fitsQuestion, prepareAttachment,
  UnreadableFileError,
} from '@tensorpass/aiconnect/attachments';
import type { AttachmentPolicy, AttachmentRefusal } from '@tensorpass/aiconnect/attachments';
import { useModuleCopy } from '../../../ModuleCopyContext.ts';
import type { ModuleMessages } from '../../../messages.ts';
import { attachmentList, heldBytes, readyAttachments, stillReading } from './attachmentList.ts';
import type { AttachmentAction, AttachmentItem } from './attachmentList.ts';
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
  // The list with every change applied at once, ahead of the render: files read at the same time check the
  // count and the bytes against each other, and a file removed while it was read is known to be gone.
  const latest = useRef<AttachmentItem[]>(items);
  const apply = useCallback((action: AttachmentAction) => {
    latest.current = attachmentList(latest.current, action);
    dispatch(action);
  }, []);
  const [note, setNote] = useState<string | null>(null);

  // A file removed while it was read leaves no note.
  const read = useCallback(async (file: File, item: AttachmentItem, mediaType: string, rules: AttachmentPolicy) => {
    const held = () => latest.current.some((each) => each.id === item.id);
    try {
      const prepared = await prepareAttachment(file, item.kind, mediaType);
      if (!held()) {
        return;
      }
      if (!fitsQuestion(prepared.bytes, heldBytes(latest.current, item.id), rules)) {
        apply({ type: 'remove', id: item.id });
        setNote(refusalText('size', rules, moduleMessages, locale));
        return;
      }
      apply({ type: 'ready', id: item.id, prepared });
    } catch (error) {
      if (!held()) {
        return;
      }
      apply({ type: 'remove', id: item.id });
      setNote(error instanceof UnreadableFileError
        ? moduleMessages.attachUnreadable.replaceAll('{name}', file.name)
        : moduleMessages.attachRefusedType);
    }
  }, [apply, moduleMessages, locale]);

  const add = useCallback((files: File[]) => {
    if (!policy) {
      return;
    }
    setNote(null);
    for (const file of files) {
      const check = checkAttachment(file, policy, latest.current.length);
      if (!check.ok) {
        setNote(refusalText(check.refusal, policy, moduleMessages, locale));
        continue;
      }
      const item = { id: crypto.randomUUID(), name: file.name, size: file.size, kind: check.kind, prepared: null };
      apply({ type: 'add', item });
      void read(file, item, check.mediaType, policy);
    }
  }, [policy, apply, moduleMessages, locale, read]);

  const remove = useCallback((id: string) => {
    setNote(null);
    apply({ type: 'remove', id });
  }, [apply]);

  const clear = useCallback(() => {
    setNote(null);
    apply({ type: 'clear' });
  }, [apply]);

  return {
    policy, items, note, add, remove, clear, ready: readyAttachments(items), reading: stillReading(items),
  };
}

export type Attachments = ReturnType<typeof useAttachments>;
