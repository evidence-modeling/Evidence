import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAui } from '@evidence/desktop-ui-chat';
import { agentReplayBlock } from '../../state/agentReplay';
import {
  requestsModelChange,
  type AgentThreadOptions,
} from '../../state/useAgentThreadAdapter';
import type { ScopedAgentDraftState } from './useScopedAgentDrafts';

export type ComposerPrefill = { text: string; onPreserveEdits?: () => void };

function useComposerDraft(
  draft?: ComposerPrefill,
  preserveExisting = false,
  onApply?: (text: string) => void,
  scope?: string,
) {
  const aui = useAui();
  const applied = useRef<typeof draft>(undefined);
  const suggestedText = useRef<Map<string | undefined, string>>(undefined);
  useLayoutEffect(() => {
    if (!draft || applied.current === draft) return;
    applied.current = draft;
    const composer = aui.composer();
    const previous = composer.getState().text;
    if (draft.onPreserveEdits) {
      const seeds = (suggestedText.current ??= new Map());
      if (previous.trim() && previous !== seeds.get(scope)) {
        if (previous !== draft.text) draft.onPreserveEdits();
        return;
      }
      seeds.set(scope, draft.text);
      if (previous !== draft.text) composer.setText(draft.text);
      return;
    }
    if (
      (preserveExisting && previous.trim()) ||
      previous === draft.text ||
      previous.endsWith(`\n\n${draft.text}`)
    )
      return;
    const text = previous.trim() ? `${previous}\n\n${draft.text}` : draft.text;
    composer.setText(text);
    onApply?.(text);
  }, [aui, draft, preserveExisting, onApply, scope]);
}

export type ComposerQuestion = { scope: string; text: string };
export interface ComposerMode {
  setReadOnly: (enabled: boolean) => void;
  writeDraftScope: string | undefined;
  label: string;
  unavailable?: string;
}

function useEditableQuestions({
  agent: { messages, focusByMessageId },
  glossaryMode,
  readOnlyMode,
  readOnlyStoryScope,
  reviewScope,
  scope,
}: {
  agent: Pick<AgentThreadOptions['agent'], 'messages' | 'focusByMessageId'>;
  glossaryMode: boolean;
  readOnlyMode?: boolean;
  readOnlyStoryScope?: string;
  reviewScope?: string;
  scope?: string;
}) {
  return useMemo(() => {
    const result = new Map<string, string>();
    for (const message of messages) {
      const { role, id, content, metadata } = message;
      const custom = metadata?.custom;
      if (
        role !== 'user' ||
        !id ||
        typeof content !== 'string' ||
        message.attachments?.length ||
        custom?.composerScope !== (readOnlyStoryScope ?? scope)
      )
        continue;
      const focus = focusByMessageId.get(id);
      const glossary = custom?.readOnlyContextId !== undefined;
      const storyQuestion = focus?.kind === 'canvas' && !!focus.storyQuestion;
      const reviewDiscussion =
        focus?.kind === 'canvas' && !!focus.reviewDiscussion;
      if (glossaryMode ? !glossary : glossary) continue;
      if (readOnlyStoryScope ? !storyQuestion : storyQuestion) continue;
      if (reviewDiscussion && !reviewScope) continue;
      if (
        !glossary &&
        !storyQuestion &&
        !reviewDiscussion &&
        agentReplayBlock(message, focus) &&
        !(readOnlyMode && focus && 'readOnly' in focus && focus.readOnly)
      )
        continue;
      result.set(id, content);
    }
    return result;
  }, [
    messages,
    focusByMessageId,
    glossaryMode,
    readOnlyMode,
    readOnlyStoryScope,
    reviewScope,
    scope,
  ]);
}

export interface AgentComposerInputBindings {
  composing: boolean;
  needsWriteMode: boolean | undefined;
  modeHint: string | undefined;
  characterLimit: number | undefined;
  characterCount: number;
  overLimit: boolean;
  savedDraft: string | undefined;
  restoreSaved: () => void;
  discardSaved: () => void;
  setComposing: (composing: boolean) => void;
  changeText: (value: string) => void;
  dismissFocus: (() => void) | undefined;
  switchToWriteMode: () => void;
  changeMode: (value: string) => void;
}

interface AgentComposerInputState extends AgentComposerInputBindings {
  text: string;
  questions: ReadonlyMap<string, string>;
  canActOnEmptyDraft: () => boolean;
  selectQuestion: (id: string) => void;
  editQuestion: (question: string) => void;
  clearInput: () => void;
  replaceQuestion: (value: string) => void;
}

export function useAgentComposerInput({
  scope,
  reviewScope,
  composerDraft,
  reviewDraft,
  onReviewDraftEdit,
  drafts,
  currentScope,
  updateDraft,
  clearDrafts,
  isMaterialRejected,
  glossaryMode,
  readOnlyMode,
  mode,
  readOnlyStoryScope,
  focusComposer,
  onEditingChange,
  onDismissFocus,
  onQuestion,
  agent,
  reviewCharacterLimit,
}: Pick<
  ScopedAgentDraftState,
  | 'drafts'
  | 'currentScope'
  | 'updateDraft'
  | 'clearDrafts'
  | 'isMaterialRejected'
> & {
  scope?: string;
  reviewScope?: string;
  composerDraft?: ComposerPrefill;
  reviewDraft?: { text: string };
  onReviewDraftEdit?: (text: string) => void;
  glossaryMode: boolean;
  readOnlyMode?: boolean;
  mode?: ComposerMode;
  readOnlyStoryScope?: string;
  focusComposer: () => void;
  onEditingChange?: (editing: boolean) => void;
  onDismissFocus?: () => void;
  onQuestion?: (id: string) => ComposerQuestion | undefined;
  agent: Pick<AgentThreadOptions['agent'], 'messages' | 'focusByMessageId'>;
  reviewCharacterLimit?: number;
}): AgentComposerInputState {
  const aui = useAui();
  useLayoutEffect(() => {
    if (currentScope.current === scope) return;
    currentScope.current = scope;
    aui.composer().setText(drafts.get(scope)?.text ?? '');
  }, [aui, currentScope, drafts, scope]);
  useLayoutEffect(
    () =>
      aui.subscribe(() => {
        updateDraft(currentScope.current, aui.composer().getState().text);
      }),
    [aui, currentScope, updateDraft],
  );
  // Restore the destination scope before applying a prefill.
  const clearedGlossaryDrafts = useRef(new Set<string>());
  const clearedGlossaryDraft =
    glossaryMode &&
    scope !== undefined &&
    clearedGlossaryDrafts.current.has(scope);
  useComposerDraft(
    clearedGlossaryDraft ? undefined : composerDraft,
    glossaryMode,
    undefined,
    scope,
  );
  useComposerDraft(reviewDraft, false, onReviewDraftEdit);
  const [composing, setComposing] = useState(false);
  const text = drafts.get(scope)?.text ?? '';
  const editing = !!text || composing;
  useLayoutEffect(() => {
    onEditingChange?.(editing);
  }, [editing, onEditingChange, scope]);
  const needsWriteMode =
    !!mode && readOnlyMode && !composing && requestsModelChange(text);
  const writeDraftExists = !!mode && !!drafts.get(mode.writeDraftScope)?.text;
  const modeHint = needsWriteMode
    ? writeDraftExists
      ? '这条草稿请求修改模型。修改模式已有草稿，切换后可继续编辑。'
      : '这条草稿请求修改模型。切换后可继续编辑并发送。'
    : mode?.unavailable;
  const [saved, setSaved] = useState(new Map<string | undefined, string>());
  const savedDraft = saved.get(scope);
  const discardSaved = () =>
    setSaved((previous) => {
      const next = new Map(previous);
      next.delete(scope);
      return next;
    });
  const replaceQuestion = (value: string) => {
    onReviewDraftEdit?.(value);
    aui.composer().setText(value);
    focusComposer();
  };
  const questions = useEditableQuestions({
    agent,
    glossaryMode,
    readOnlyMode,
    readOnlyStoryScope,
    reviewScope,
    scope,
  });
  const characterLimit = reviewScope ? reviewCharacterLimit : undefined;
  const characterCount = characterLimit === undefined ? 0 : text.trim().length;
  const overLimit =
    characterLimit !== undefined && characterCount > characterLimit;

  const canActOnEmptyDraft = () =>
    currentScope.current === scope &&
    !isMaterialRejected() &&
    !aui.composer().getState().text;
  const selectQuestion = (id: string) => {
    if (!canActOnEmptyDraft() || composing) return;
    const question = onQuestion?.(id);
    if (!question) return;
    if (question.scope === scope) replaceQuestion(question.text);
    else {
      if (!drafts.get(question.scope)?.text)
        updateDraft(question.scope, question.text);
      focusComposer();
    }
  };
  const editQuestion = (question: string) => {
    const draft = aui.composer().getState().text;
    if (draft.trim() && draft !== question && !savedDraft)
      setSaved((previous) => new Map(previous).set(scope, draft));
    replaceQuestion(question);
  };
  const clearInput = () => {
    clearedGlossaryDrafts.current.clear();
    setSaved(new Map());
    aui.composer().setText('');
    clearDrafts();
  };
  return {
    text,
    composing,
    questions,
    savedDraft,
    canActOnEmptyDraft,
    selectQuestion,
    editQuestion,
    clearInput,
    replaceQuestion,
    characterLimit,
    characterCount,
    overLimit,
    needsWriteMode,
    modeHint,
    setComposing,
    changeText(value: string) {
      if (glossaryMode && scope !== undefined) {
        if (value) clearedGlossaryDrafts.current.delete(scope);
        else clearedGlossaryDrafts.current.add(scope);
      }
      onReviewDraftEdit?.(value);
    },
    dismissFocus:
      onDismissFocus &&
      (() => {
        onDismissFocus();
        if (!reviewScope) focusComposer();
      }),
    changeMode(value: string) {
      if (value) mode?.setReadOnly(value === 'question');
    },
    switchToWriteMode() {
      if (!mode) return;
      if (!writeDraftExists)
        updateDraft(mode.writeDraftScope, aui.composer().getState().text);
      mode.setReadOnly(false);
      focusComposer();
    },
    discardSaved,
    restoreSaved() {
      if (savedDraft) replaceQuestion(savedDraft);
      discardSaved();
    },
  };
}
