import { Button } from '@evidence/desktop-ui-kit';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { WorkbenchStage } from './useWorkbenchStage';
import type { WorkbenchTriage } from './useWorkbenchTriage';
import type { ReviewNavigation } from './useReviewNavigation';
import type { WorkbenchDiscussions } from './useWorkbenchDiscussions';
import { chooseStoryQuestion } from './storyQuestionRanking';

export function EditorNextQuestion({
  surfaces,
  stage,
  triage,
  reviews,
  inquiries,
}: {
  surfaces: Pick<EditorSurfaces, 'canvasLens' | 'stageView' | 'activeFlowStep'>;
  stage: Pick<WorkbenchStage, 'activeStory'>;
  triage: Pick<
    WorkbenchTriage,
    | 'storyTriage'
    | 'decisionFor'
    | 'canReview'
    | 'deferReviewReminder'
    | 'openTriageInbox'
  >;
  reviews: Pick<ReviewNavigation, 'openTriageItem'>;
  inquiries: Pick<
    WorkbenchDiscussions,
    | 'discussionBlocked'
    | 'nextStoryDiscussion'
    | 'openBusinessQuestion'
    | 'deferBusinessQuestion'
  >;
}) {
  if (
    surfaces.canvasLens === 'engineering' ||
    surfaces.stageView.kind !== 'story' ||
    stage.activeStory?.source !== 'authored' ||
    inquiries.discussionBlocked
  )
    return null;

  const next = chooseStoryQuestion({
    reviews: triage.storyTriage,
    discussion: inquiries.nextStoryDiscussion,
    activeStep: surfaces.activeFlowStep,
    decisionFor: triage.decisionFor,
    canReview: triage.canReview,
  });
  if (!next) return null;

  return (
    <section
      aria-label="接下来可以核对"
      data-testid="next-business-question"
      className="space-y-2 rounded-lg border border-border bg-muted/40 p-3"
    >
      <h3 className="text-xs font-medium text-muted-foreground">
        接下来可以核对 · {next.kind === 'review' ? '需要决定' : '可选讨论'}
      </h3>
      <p className="text-sm font-medium wrap-anywhere">
        {next.kind === 'review' ? next.item.title : next.item.shortQuestion}
      </p>
      <div className="flex flex-wrap gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="secondary"
          onClick={() => {
            if (next.kind === 'review') reviews.openTriageItem(next.item);
            else inquiries.openBusinessQuestion(next.item);
          }}
        >
          {next.kind === 'review' ? '去核对' : '继续讨论'}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={async (event) => {
            const reading = event.currentTarget.closest<HTMLElement>(
              '[data-workbench-story-reading]',
            );
            const deferred =
              next.kind === 'review'
                ? triage.deferReviewReminder(next.item, next.decision)
                : await inquiries.deferBusinessQuestion(next.item);
            if (deferred) reading?.focus({ preventScroll: true });
          }}
        >
          稍后讨论
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-haspopup="dialog"
          onClick={triage.openTriageInbox}
        >
          查看全部问题
        </Button>
      </div>
    </section>
  );
}
