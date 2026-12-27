import { FileText } from 'lucide-react';
import { Button } from '@evidence/desktop-ui-kit';
import { ReviewSources } from '@evidence/desktop-ui-chat';
import type { EditorPlayback } from './useEditorPlayback';
import type { EditorReview } from './useEditorReview';
import type { GlossaryQuestions } from './useGlossaryQuestion';
import type {
  GlossaryTurn,
  ComposerPreviewHandlers,
} from './useEditorComposerNavigation';
import {
  EditorReviewProposal,
  type ReviewSource,
} from './EditorReviewProposal';

export function editorComposerAnswerFooter({
  glossaryTurns,
  glossaryActive,
  glossaryAnswer,
  answerSource,
  locate,
  setFocused,
  clearPreview,
  showDelivery,
  previewHandlers,
  review,
  blocked,
  revision,
  locateReviewSource,
}: {
  glossaryTurns: ReadonlyMap<string, GlossaryTurn>;
  glossaryActive: boolean;
  glossaryAnswer?: GlossaryQuestions['answer'];
  answerSource: (messageId: string) =>
    | {
        flowId: string;
        stepKey: string;
        entityId: string;
        fieldName?: string;
        label: string;
        source: 'receipt';
      }
    | undefined;
  locate: EditorPlayback['locate'];
  setFocused: (focused: boolean) => void;
  clearPreview: () => void;
  showDelivery: () => void;
  previewHandlers: ComposerPreviewHandlers;
  review: Pick<EditorReview, 'receipts' | 'approve' | 'deny' | 'aiAvailable'>;
  blocked: boolean;
  revision: number;
  locateReviewSource: (source: ReviewSource) => void;
}) {
  return (messageId: string) => {
    const message = glossaryTurns.get(messageId);
    if (message) {
      const content = message.content;
      const text =
        message.status?.type !== 'complete'
          ? ''
          : typeof content === 'string'
            ? content
            : (content ?? [])
                .flatMap((part) => (part.type === 'text' ? [part.text] : []))
                .join('');
      const answer = glossaryAnswer?.(
        message.metadata?.custom?.readOnlyContextId,
        text,
      );
      if (!answer) return null;
      return (
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          <p>
            AI 解读 · 模型版本 {answer.revision}
            {answer.stale ? ' · 已过期' : ''}
          </p>
          {!answer.stale &&
            message.status?.type === 'complete' &&
            !answer.sources.length && <p>回答未提供可核实的词条引用。</p>}
          <ReviewSources count={answer.sources.length}>
            {answer.sources.map((source) => (
              <li key={source.number}>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={source.open}
                >
                  <FileText aria-hidden /> 〔{source.number}〕 {source.label}
                </Button>
              </li>
            ))}
          </ReviewSources>
        </div>
      );
    }
    if (glossaryActive) return null;
    const receipt = review.receipts.get(messageId);
    const source = answerSource(messageId);
    if (source) {
      const go = (destination: 'receipt' | 'contract' | 'delivery') => {
        if (!answerSource(messageId)) return;
        if (
          !locate({
            flowId: source.flowId,
            stepKey: source.stepKey,
            source: source.source,
            engineering: destination === 'contract',
            fieldName: destination === 'receipt' ? source.fieldName : undefined,
          })
        )
          return;
        setFocused(false);
        clearPreview();

        if (destination === 'delivery') showDelivery();
      };
      return (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant="outline"
            title={source.label}
            className="min-w-0 max-w-full"
            {...previewHandlers({
              kind: 'entities',
              nodeIds: [source.entityId],
            })}
            onClick={() => go('receipt')}
          >
            <FileText aria-hidden />{' '}
            <span className="truncate">{source.label}</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => go('contract')}
          >
            查看契约
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => go('delivery')}
          >
            交付检查
          </Button>
        </div>
      );
    }
    return (
      receipt && (
        <EditorReviewProposal
          receipt={receipt}
          onApprove={review.approve}
          onDeny={review.deny}
          blocked={
            blocked || (!!receipt.proposal.preview && !review.aiAvailable)
          }
          revision={revision}
          onLocate={locateReviewSource}
        />
      )
    );
  };
}
