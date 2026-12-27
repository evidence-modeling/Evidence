import { useRef, useState } from 'react';
import {
  type StoryReviewList,
  type TriageFilter,
  useStoryNavigation,
} from '@evidence/desktop-feature-story';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorReview } from './useEditorReview';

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
  type ReviewListState = {
    flowId?: string;
    restore?: React.ComponentProps<typeof StoryReviewList>['restore'];
  };
  const [reviewList, setReviewList] = useState<ReviewListState>();
  const reviewAnchor = useRef<ReviewListState>(undefined);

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

  return {
    triageFilter,
    setTriageFilter,
    reviewList,
    setReviewList,
    reviewAnchor,
    openTriageInbox,
    reviewItem,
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
