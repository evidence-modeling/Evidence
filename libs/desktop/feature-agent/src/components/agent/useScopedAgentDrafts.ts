import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  MessageNotSentError,
  type ExternalThreadAdapter,
} from '@evidence/desktop-ui-chat';
import type { ScopedComposerDrafts } from './AgentComposer';

export interface ScopedAgentDraftState {
  drafts: ScopedComposerDrafts;
  materialRejected: boolean;
  isMaterialRejected: () => boolean;
  onMaterialRejectionChange: (rejected: boolean) => void;
  currentScope: RefObject<string | undefined>;
  updateDraft: (scope: string | undefined, text: string) => void;
  clearDrafts: () => void;
}

export function useScopedAgentDrafts(
  scope: string | undefined,
  transientDraftScope: string | undefined,
  onNew: ExternalThreadAdapter['onNew'],
): ScopedAgentDraftState & {
  send: NonNullable<ExternalThreadAdapter['onNew']>;
} {
  const currentScope = useRef(scope);
  const cleared = useRef(0);
  const transientScope = useRef(transientDraftScope);
  const drafts = useRef<ScopedComposerDrafts>(new Map());
  const rejectedScopes = useRef(new Set<string | undefined>());
  const [visibleDrafts, setDrafts] = useState(drafts.current);
  const [visibleRejectedScopes, setRejectedScopes] = useState(
    rejectedScopes.current,
  );
  const updateRejectedScope = useCallback(
    (key: string | undefined, rejected: boolean) => {
      if (rejectedScopes.current.has(key) === rejected) return;
      const next = new Set(rejectedScopes.current);
      if (rejected) next.add(key);
      else next.delete(key);
      rejectedScopes.current = next;
      setRejectedScopes(next);
    },
    [],
  );
  const updateDraft = useCallback((key: string | undefined, text: string) => {
    if ((drafts.current.get(key)?.text ?? '') === text) return;
    const next = new Map(drafts.current);
    if (text) next.set(key, { text, updatedAt: Date.now() });
    else next.delete(key);
    drafts.current = next;
    setDrafts(next);
  }, []);
  useLayoutEffect(() => {
    const previous = transientScope.current;
    transientScope.current = transientDraftScope;
    if (previous && previous !== transientDraftScope) {
      updateDraft(previous, '');
      updateRejectedScope(previous, false);
    }
  }, [transientDraftScope, updateDraft, updateRejectedScope]);

  const send: NonNullable<ExternalThreadAdapter['onNew']> = async (message) => {
    const generation = cleared.current;
    try {
      if (rejectedScopes.current.has(scope)) throw new MessageNotSentError();
      await onNew?.(message);
    } catch (error) {
      if (!(error instanceof MessageNotSentError)) throw error;
      if (cleared.current !== generation) return;
      if (
        scope !== undefined &&
        scope === transientDraftScope &&
        scope !== transientScope.current
      )
        return;
      if (currentScope.current === scope) throw error;
      // A late failure belongs to the composer that sent the message.
      const text = message.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('\n');
      updateDraft(
        scope,
        [text, drafts.current.get(scope)?.text].filter(Boolean).join('\n'),
      );
    }
  };
  return {
    send,
    drafts: visibleDrafts,
    materialRejected: visibleRejectedScopes.has(scope),
    isMaterialRejected: () => rejectedScopes.current.has(scope),
    onMaterialRejectionChange: (rejected: boolean) =>
      updateRejectedScope(scope, rejected),
    currentScope,
    updateDraft,
    clearDrafts: () => {
      cleared.current++;
      drafts.current = new Map();
      rejectedScopes.current = new Set();
      setDrafts(drafts.current);
      setRejectedScopes(rejectedScopes.current);
    },
  };
}
