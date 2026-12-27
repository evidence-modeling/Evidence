import type { CanvasAiIntent } from '@evidence/desktop-contracts/canvas';
import { toast } from '@evidence/desktop-ui-kit';
import { focusOfSelection } from '@evidence/desktop-feature-canvas';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import { draftRequest } from './guidedIntent';
import { canvasFocus } from './useEditorComposerFocus';

export function submitEditorComposerIntent(
  intent: CanvasAiIntent,
  {
    modeling,
    current,
    revision,
    currentRevision,
    conversationDraftScope,
    selection,
    receiptId,
    draft,
    discussionReply,
    questionMode,
    modelingMode,
  }: {
    modeling: Pick<
      EditorModeling,
      | 'dispatchIntent'
      | 'submitModelingIntent'
      | 'submitStoryComments'
      | 'dismissComposerDraft'
      | 'completeComposerDraft'
    >;
    current: () => boolean;
    revision: number;
    currentRevision: () => number;
    conversationDraftScope?: string;
    selection: EditorSessionState['selection'];
    receiptId?: string;
    draft: EditorModeling['composerDraft'];
    discussionReply?: {
      focus: CanvasAiIntent['focus'];
      scope?: string;
      canReply: () => boolean;
    };
    questionMode?: {
      focus?: Exclude<CanvasAiIntent['focus'], { kind: 'what_if' }>;
      scope?: string;
      ready: boolean;
    };
    modelingMode: boolean;
  },
) {
  const { dispatchIntent } = modeling;
  if (discussionReply) {
    if (!current() || !intent.prompt?.trim() || !discussionReply.canReply())
      return Promise.resolve(false);
    return dispatchIntent(
      { ...intent, focus: discussionReply.focus, sketch: false },
      '',
      discussionReply.scope,
      { revision },
    );
  }
  if (modelingMode && intent.prompt) {
    if (!current()) return Promise.resolve(false);
    if (intent.prompt.trim() === draftRequest) {
      toast.info('请补充要起草的业务范围。');
      return Promise.resolve(false);
    }
    return modeling.submitModelingIntent(intent, conversationDraftScope);
  }
  if (questionMode) {
    if (!current() || !questionMode.ready || intent.focus.kind === 'what_if')
      return Promise.resolve(false);
    return dispatchIntent(
      {
        prompt: intent.prompt,
        sketch: false,
        focus: questionMode.focus ?? intent.focus,
        readOnly: true,
      },
      '',
      questionMode.scope,
      { revision },
    );
  }
  if (!draft) return dispatchIntent(intent, '', conversationDraftScope);
  if (draft.storyCommentBatchId && intent.prompt?.trim() !== draft.text) {
    const focus =
      focusOfSelection(selection) ??
      (receiptId
        ? { kind: 'entities' as const, nodeIds: [receiptId] }
        : canvasFocus);
    return dispatchIntent(
      { ...intent, focus },
      '',
      conversationDraftScope,
    ).then((sent) => {
      if (sent) modeling.dismissComposerDraft(draft);
      return sent;
    });
  }
  if (draft.storyCommentBatchId)
    return modeling
      .submitStoryComments(draft.storyCommentBatchId, {
        ...intent,
        focus: draft.focus,
      })
      .then((result) => {
        if (result === 'stale')
          toast.info('故事或修改意见已更新，请重新核对后生成草稿。');

        return result === 'committed';
      });
  if (draft.revision !== currentRevision()) {
    modeling.dismissComposerDraft(draft);
    toast.info('模型已更新，请重新检查后准备修复草稿。');
    return Promise.resolve(false);
  }
  return dispatchIntent({ ...intent, ...draft.intent }, '', draft.scope, {
    revision: draft.revision,
  }).then((sent) => {
    if (sent) modeling.completeComposerDraft(draft);
    return sent;
  });
}
