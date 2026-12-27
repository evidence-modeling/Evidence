import { useId } from 'react';
import { Button } from '@evidence/desktop-ui-kit';
import { DraftRestore } from '@evidence/desktop-ui-chat';
import { BusinessAnswerChoices } from '@evidence/desktop-feature-story';
import type { BusinessQuestion } from '@evidence/model-core';
import type { EditorReview } from './useEditorReview';
import type { EditorComposerBusinessDiscussion } from './useEditorComposerConversation';

export function EditorComposerDiscussion({
  discussion,
  visibleDiscussion,
  discussionItem,
  hasDiscussionDraft,
  blocked,
  focusComposer,
  glossaryActive,
  glossaryUnavailable,
  review,
  hasStoryContext,
  label,
}: {
  discussion?: Pick<
    EditorComposerBusinessDiscussion,
    'blocked' | 'onStart' | 'onAnswer' | 'onLater'
  >;
  visibleDiscussion?: BusinessQuestion;
  discussionItem?: BusinessQuestion;
  hasDiscussionDraft: boolean;
  blocked: boolean;
  focusComposer: () => void;
  glossaryActive: boolean;
  glossaryUnavailable?: string;
  review?: Pick<
    EditorReview,
    | 'questionText'
    | 'recordQuestion'
    | 'notice'
    | 'recentInput'
    | 'restore'
    | 'discardRecentInput'
  >;
  hasStoryContext: boolean;
  label: string;
}) {
  const discussionQuestionId = useId();
  const recentInput = review?.recentInput;
  return (
    <>
      {discussion && visibleDiscussion && (
        <div className="flex w-full min-w-0 flex-col gap-2 py-2 text-sm">
          <p id={discussionQuestionId} className="wrap-anywhere">
            {visibleDiscussion.question}
          </p>
          <BusinessAnswerChoices
            item={visibleDiscussion}
            questionId={discussionQuestionId}
            blocked={blocked || discussion.blocked}
            onChoose={discussion.onStart}
          />
          {discussionItem && hasDiscussionDraft && (
            <p className="text-muted-foreground">
              可补充具体约定，再发送讨论回复。
            </p>
          )}
          <div className="flex flex-wrap items-center gap-1">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="touch-target"
              disabled={blocked || discussion.blocked}
              onClick={() => {
                if (discussionItem) {
                  discussion.onAnswer(discussionItem);
                  focusComposer();
                } else discussion.onStart(visibleDiscussion);
              }}
            >
              {discussionItem ? '标为已回答' : '自己回答'}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="touch-target"
              onClick={() => {
                discussion.onLater(visibleDiscussion);
                focusComposer();
              }}
            >
              稍后讨论
            </Button>
          </div>
        </div>
      )}
      {glossaryActive && (
        <p role="status" className="w-full text-xs text-muted-foreground">
          {glossaryUnavailable ??
            '词典只读提问。修改业务定义时，请使用字段审阅或建模操作。'}
        </p>
      )}
      {review && (
        <div className="w-full min-w-0 space-y-1 wrap-anywhere text-xs">
          {!hasStoryContext && <p className="font-medium">{label}</p>}
          <p className="text-muted-foreground">
            关闭工作区会丢弃本次讨论的原话和未发草稿。
          </p>
          {review.questionText && (
            <Button size="xs" variant="outline" onClick={review.recordQuestion}>
              记录为待核实问题
            </Button>
          )}
          {review.notice && <p role="status">{review.notice}</p>}
          {recentInput && (
            <DraftRestore
              draft={recentInput}
              onRestore={() => review.restore(recentInput)}
              onDiscard={review.discardRecentInput}
            />
          )}
        </div>
      )}
    </>
  );
}
