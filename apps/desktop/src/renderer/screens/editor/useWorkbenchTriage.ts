import { useMemo, useRef, useState } from 'react';
import {
  type StoryReviewList,
  type TriageFilter,
  type TriageItem,
  useStoryNavigation,
} from '@evidence/desktop-feature-story';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorReview } from './useEditorReview';
import { canonicalStepRef, digestCanonicalJson } from '@evidence/schema';
import type { WorkbenchDiscussions } from './useWorkbenchDiscussions';
import { isQuestionInFlow, useReviewReminders } from './useBusinessDiscussions';
import type { ReviewDecision } from './storyQuestionRanking';

type ReviewListState = {
  flowId?: string;
  restore?: React.ComponentProps<typeof StoryReviewList>['restore'];
};

export function useWorkbenchTriage({
  surfaces,
  state,
  review,
}: {
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  review: EditorReview;
}) {
  const { selectedFlowId, storyLocation } = surfaces;
  const [triageFilter, setTriageFilter] = useState<TriageFilter>('all');
  const [reviewList, setReviewList] = useState<ReviewListState>();
  const reviewAnchor = useRef<ReviewListState>(undefined);
  const questionReturn = useRef<ReviewListState>(undefined);

  const openTriageInbox = () => setReviewList({});

  const scope = review.subject?.target;
  const reviewItem =
    scope && (scope.kind === 'assumption' || scope.kind === 'dispute')
      ? scope
      : storyLocation?.item;
  const reviewIdentity = reviewItem
    ? reviewItem.kind === 'assumption'
      ? { assumptionId: reviewItem.id }
      : { disputeId: reviewItem.id }
    : undefined;
  const {
    contextKinds,
    contextLabels,
    terminalWorkObjectRefs,
    inbox,
    storyTriage,
    filteredInbox,
    history: reviewHistory,
    otherInStory,
    nextInStory,
    nextInInbox,
    nextAssumption,
    pendingAssumptionCount,
    journeys,
    structuralFlows,
  } = useStoryNavigation(
    state.document,
    state.flows,
    selectedFlowId,
    reviewIdentity,
    triageFilter,
  );

  const { assumptions, disputes } = state.document;
  const decisions = useMemo(
    () => ({
      assumption: new Map(
        assumptions
          ?.filter(({ status }) => status === 'ai_assumed')
          .map((item) => [item.id, item]),
      ),
      dispute: new Map(
        disputes
          ?.filter(({ status }) => status === 'pending_review')
          .map((item) => [item.id, item]),
      ),
    }),
    [assumptions, disputes],
  );
  const decisionFor = ({ kind, id }: TriageItem): ReviewDecision | undefined =>
    decisions[kind].get(id);
  const decisionCount = inbox.reduce(
    (count, item) => count + Number(!!decisionFor(item)),
    0,
  );
  const reminders = useReviewReminders(
    state.rootPath,
    state.document.manifest.id,
  );
  // Prefix the ID because assumption and dispute IDs can coincide.
  const reminderId = (decision: ReviewDecision) =>
    JSON.stringify([decision.type, decision.id]);
  const cannotReview =
    !state.runtimeConnected ||
    !!state.reloadError ||
    state.persistence.kind === 'conflict' ||
    state.session.isDocumentLocked() ||
    state.session.revision() !== state.persistenceRevision;
  const canReview = (item: TriageItem, decision: ReviewDecision) =>
    !cannotReview &&
    (item.kind === 'assumption'
      ? !review.blockedAssumptions.has(item.id)
      : !review.disputeFeedback.get(item.id)?.busy) &&
    !reminders.postponed(reminderId(decision), () =>
      digestCanonicalJson(decision),
    );
  const deferReviewReminder = (item: TriageItem, decision: ReviewDecision) => {
    if (
      !canReview(item, decision) ||
      state.session.revision() !== state.persistenceRevision ||
      !surfaces.allowModelAction()
    )
      return false;
    return reminders.postpone({
      id: reminderId(decision),
      fingerprint: digestCanonicalJson(decision),
    });
  };

  const questionsForList = ({
    pending,
    later,
    answered,
  }: WorkbenchDiscussions['discussions']): React.ComponentProps<
    typeof StoryReviewList
  >['questions'] => {
    const flowId = reviewList?.flowId;
    const flow = flowId
      ? state.flows.find((item) => item.flowId === flowId)
      : undefined;
    const refs =
      flow &&
      new Set(
        flow.steps.flatMap((step) =>
          flow.journey || step.origin === 'local'
            ? [canonicalStepRef(step.storyId, step.stepId)]
            : [],
        ),
      );
    const rows: Array<
      React.ComponentProps<typeof StoryReviewList>['questions'][number]
    > = [];
    for (const [status, questions] of [
      ['pending', pending],
      ['later', later],
      ['answered', answered],
    ] as const) {
      for (const item of questions) {
        if (!flowId || isQuestionInFlow(item, flowId, refs))
          rows.push({ item, status });
      }
    }
    return rows;
  };

  return {
    triageFilter,
    setTriageFilter,
    reviewList,
    setReviewList,
    reviewAnchor,
    questionReturn,
    questionsForList,
    openTriageInbox,
    reviewItem,
    decisionCount,
    decisionFor,
    canReview,
    deferReviewReminder,
    contextKinds,
    contextLabels,
    terminalWorkObjectRefs,
    inbox,
    storyTriage,
    filteredInbox,
    reviewHistory,
    otherInStory,
    nextInStory,
    nextInInbox,
    nextAssumption,
    pendingAssumptionCount,
    journeys,
    structuralFlows,
  };
}

export type WorkbenchTriage = ReturnType<typeof useWorkbenchTriage>;
