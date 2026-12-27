import type { StoryReviewFocus } from '@evidence/desktop-contracts/agentIpc';
import type { StoryScene } from '@evidence/model-core';
import { Button, Textarea } from '@evidence/desktop-ui-kit';
import { useState, useSyncExternalStore } from 'react';
import type {
  StoryReviewComments,
  ValidateComments,
} from '../../state/useStoryReviewComments';

type Review = (focus: StoryReviewFocus) => Promise<boolean>;

export function useStoryDrawerComments({
  comments,
  flowId,
  authored,
  onReview,
  controlledListOpen,
  onListClose,
}: {
  comments: StoryReviewComments;
  flowId?: string;
  authored: boolean;
  onReview?: Review;
  controlledListOpen?: boolean;
  onListClose?: () => void;
}) {
  const [localCommentListFlow, setCommentListFlow] = useState<string>();
  const queue = comments.forFlow(flowId);
  const canComment = authored && !!flowId;
  const openComment = canComment
    ? (scene: StoryScene, fieldName?: string, immediate?: boolean) =>
        comments.openEditor({
          flowId,
          scene,
          fieldName,
          direct: !!onReview && !!immediate,
        })
    : undefined;
  return {
    queue,
    openComment,
    listOpen: controlledListOpen ?? localCommentListFlow === flowId,
    openList: () => setCommentListFlow(flowId),
    closeList: onListClose ?? (() => setCommentListFlow(undefined)),
  };
}

export function StoryDrawerCommentEditor({
  comments,
  flowId,
  queuedCount,
  busy,
  onReview,
  validateComments,
}: {
  comments: StoryReviewComments;
  flowId?: string;
  queuedCount: number;
  busy: boolean;
  onReview?: Review;
  validateComments: ValidateComments;
}) {
  const currentDraft = useSyncExternalStore(comments.subscribe, () =>
    comments.editorForFlow(flowId),
  );
  const sending = useSyncExternalStore(comments.subscribe, comments.isSending);
  const failedDirectDraftId = useSyncExternalStore(
    comments.subscribe,
    comments.getFailedDirectDraftId,
  );
  const commentError =
    !!currentDraft && currentDraft.id === failedDirectDraftId;
  if (!currentDraft) return null;
  return (
    <footer className="shrink-0 space-y-2 border-t border-border bg-surface p-3">
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (currentDraft.direct && onReview) {
            if (!busy)
              void comments.submitDirect(
                currentDraft.key,
                validateComments,
                onReview,
              );
          } else comments.saveEditor(currentDraft.key);
        }}
      >
        <label className="block space-y-1 font-medium">
          <span>
            第 {currentDraft.scene.stepIndex} 步《
            {currentDraft.scene.activity.workObject.entityLabel}》
            {currentDraft.fieldName ? ` · ${currentDraft.fieldName}` : ''}
          </span>
          <Textarea
            autoFocus
            value={currentDraft.text}
            maxLength={4000}
            placeholder="说明这一步应该怎么改"
            onChange={(event) =>
              comments.edit(currentDraft.key, event.currentTarget.value)
            }
          />
        </label>
        <div className="flex flex-wrap gap-1.5">
          <Button
            type="submit"
            size="xs"
            disabled={
              !currentDraft.text.trim() ||
              (currentDraft.direct ? busy || sending : queuedCount >= 50)
            }
          >
            {currentDraft.direct ? '交给 AI 修改' : '保存修改意见'}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => comments.closeEditor(currentDraft.key)}
          >
            取消
          </Button>
        </div>
      </form>
      {commentError && (
        <p role="alert" className="text-destructive">
          本轮修订未完成，可重试。已收集的意见仍保留。
        </p>
      )}
    </footer>
  );
}
