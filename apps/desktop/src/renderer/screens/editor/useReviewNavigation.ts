import { useLayoutEffect, useState } from 'react';
import {
  resolveStoryTraces,
  storyProjectionStepKey,
} from '@evidence/model-core';
import { equalJsonData, type Assumption } from '@evidence/schema';
import {
  buildTriage,
  type StoryLocation,
  type StoryLocationSource,
  type TriageItem,
} from '@evidence/desktop-feature-story';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { EditorReview } from './useEditorReview';
import type { WorkbenchReading } from './useWorkbenchReading';
import type { WorkbenchTriage } from './useWorkbenchTriage';
import type { EditorPlayback } from './useEditorPlayback';

type ReviewSource = {
  storyId: string;
  stepId: string;
  fieldName?: string;
};

export function useReviewNavigation({
  surfaces,
  state,
  modeling,
  review,
  annotations,
  triage,
  playback,
}: {
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  modeling: EditorModeling;
  review: EditorReview;
  annotations: WorkbenchReading;
  triage: WorkbenchTriage;
  playback: EditorPlayback;
}) {
  const { selectedFlowId, storyLocation } = surfaces;
  const { modelActionsBlocked } = modeling;
  const { showLocatedStory } = annotations;
  const { filteredInbox, nextInInbox } = triage;
  const { story } = playback;
  const [discussionJump, setDiscussionJump] = useState<{
    item: TriageItem;
    afterNonce?: number;
  }>();
  const [reviewReturn, setReviewReturn] = useState<StoryLocation>();
  const [locatedReview, setLocatedReview] = useState<{
    nonce: number;
    stepFocusVersion: number;
    flowId: string;
    stepKey?: string;
  }>();
  const locatedReviewNonce = locatedReview?.nonce;
  // A save invalidates the jump request, not the review the reader is still on.
  const atReviewedStep =
    locatedReview?.stepFocusVersion === surfaces.stepFocusVersion &&
    locatedReview.flowId === selectedFlowId &&
    locatedReview.stepKey === story.step?.ref;
  const onReviewLocated = (nonce: number) => {
    if (storyLocation?.nonce !== nonce) return;
    setLocatedReview({
      nonce,
      stepFocusVersion: surfaces.stepFocusVersion,
      flowId: storyLocation.flowId,
      stepKey: storyLocation.stepKey,
    });
  };

  const openStep = (
    flowId: string,
    sequence: number | undefined,
    stepId: string | undefined,
    engineering: boolean,
    source: StoryLocationSource = 'diagnostic',
  ) => {
    const flow = playback.localFlows.find((entry) => entry.flowId === flowId);
    const step = flow?.steps.find(
      (entry) =>
        (flow.journey || entry.origin === 'local') &&
        (sequence === undefined || entry.sequence === sequence) &&
        (stepId === undefined || entry.stepId === stepId),
    );
    if ((sequence !== undefined || stepId !== undefined) && !step) return false;
    return playback.locate({ flowId, stepKey: step?.ref, engineering, source });
  };
  const openTriageItem = ({ kind, id, flowId, stepKey }: TriageItem) => {
    setReviewReturn(undefined);
    const located = playback.locate({
      flowId,
      stepKey,
      item: { kind, id },
      source: 'review',
    });
    if (located) {
      review.exit();
      showLocatedStory();
    }
    return located;
  };
  const deferAssumption = ({ id }: Assumption) => {
    review.exit();
    const next = filteredInbox.find(
      (item) => item.kind !== 'assumption' || item.id !== id,
    );
    if (!next || !openTriageItem(next)) triage.openTriageInbox();
  };
  const openStepDiscussion = () => {
    const scene = story.scene;
    if (!scene || !selectedFlowId) {
      modeling.focusComposer();
      return;
    }
    const step = { storyId: scene.storyId, stepId: scene.stepId };
    review.open({
      label: '核对本步',
      target: { kind: 'step', ...step },
      flowId: selectedFlowId,
      stepRef: storyProjectionStepKey(scene),
    });
    modeling.focusComposer();
  };
  const discussTriage = () => {
    const item = filteredInbox[0];
    if (!item) {
      openStepDiscussion();
      return;
    }
    if (openTriageItem(item))
      setDiscussionJump({ item, afterNonce: storyLocation?.nonce });
  };
  useLayoutEffect(() => {
    if (!discussionJump || storyLocation?.nonce === discussionJump.afterNonce)
      return;
    const { item } = discussionJump;
    if (
      storyLocation?.item?.id !== item.id ||
      storyLocation.item.kind !== item.kind
    ) {
      setDiscussionJump(undefined);
      return;
    }
    if (locatedReviewNonce !== storyLocation.nonce) return;
    setDiscussionJump(undefined);
    const step = state.flows
      .find(({ flowId }) => flowId === item.flowId)
      ?.steps.find(({ ref }) => ref === item.stepKey);
    if (!review.aiAvailable) return;
    review.open({
      label: item.title,
      target: { kind: item.kind, id: item.id },
      flowId: item.flowId,
      stepRef: step?.ref,
    });
    modeling.focusComposer();
  }, [
    discussionJump,
    locatedReviewNonce,
    storyLocation,
    state.flows,
    review,
    modeling.focusComposer,
  ]);
  const confirmBatch = async (selected: readonly Assumption[]) => {
    if (modelActionsBlocked || !surfaces.allowModelAction())
      throw Error('当前无法确认审阅。');
    const revision = state.session.revision();
    const live = state.session.getDocument();
    const liveItems = selectedFlowId
      ? buildTriage(live, resolveStoryTraces(live)).byFlow.get(selectedFlowId)
      : undefined;
    const invalid = selected.filter(
      (item) =>
        !liveItems?.some(
          ({ id, kind, processed }) =>
            kind === 'assumption' && id === item.id && !processed,
        ) ||
        item.status !== 'ai_assumed' ||
        review.blockedAssumptions.has(item.id) ||
        !equalJsonData(
          item,
          live.assumptions?.find(({ id }) => id === item.id),
        ),
    );
    if (invalid.length)
      throw Error(
        `请重新核对 · ${invalid.map(({ summary }) => summary).join('、')}`,
      );
    const saved = await state.session.requestEdit(
      {
        operator: 'resolve_assumptions',
        input: {
          resolutions: selected.map(({ id }) => ({ id, action: 'confirm' })),
        },
      },
      { expectedRevision: revision },
    );
    if (!saved) throw Error('未能保存口径确认，请重新核对。');
  };
  const locateReviewSource = (
    source: Pick<ReviewSource, 'storyId' | 'stepId' | 'fieldName'>,
    returnTo?: StoryLocation,
  ) => {
    const flows = playback.localFlows;
    const flow = [
      flows.find(({ flowId }) => flowId === selectedFlowId),
      ...flows,
    ].find((candidate) =>
      candidate?.steps.some(
        (step) =>
          step.storyId === source.storyId &&
          step.stepId === source.stepId &&
          (candidate.journey || step.origin === 'local'),
      ),
    );
    const step = flow?.steps.find(
      (entry) =>
        entry.storyId === source.storyId &&
        entry.stepId === source.stepId &&
        (flow.journey || entry.origin === 'local'),
    );
    if (!flow || !step) return;
    const returnTarget = review.subject?.target;
    const returnStep =
      returnTarget &&
      state.flows
        .find(({ flowId }) => flowId === review.subject?.flowId)
        ?.steps.find(({ ref }) => ref === review.subject?.stepRef);
    const previous =
      returnTo ??
      (returnStep && review.subject?.flowId
        ? {
            flowId: review.subject.flowId,
            stepKey: returnStep.ref,
            source: 'review' as const,
            item:
              returnTarget?.kind === 'assumption' ||
              returnTarget?.kind === 'dispute'
                ? returnTarget
                : undefined,
          }
        : storyLocation);
    if (
      playback.locate({
        flowId: flow.flowId,
        stepKey: step.ref,
        fieldName: source.fieldName,
        engineering: false,
        source: 'receipt',
      })
    )
      setReviewReturn(previous);
  };

  const openNextTriage = nextInInbox
    ? () => openTriageItem(nextInInbox)
    : undefined;

  return {
    reviewReturn,
    setReviewReturn,
    atReviewedStep,
    onReviewLocated,
    openStep,
    openTriageItem,
    deferAssumption,
    openStepDiscussion: review.aiAvailable ? openStepDiscussion : undefined,
    discussTriage: review.aiAvailable ? discussTriage : undefined,
    configureAi: review.aiAvailable ? undefined : modeling.ai?.openSettings,
    confirmBatch,
    locateReviewSource,
    openNextTriage,
  };
}

export type ReviewNavigation = ReturnType<typeof useReviewNavigation>;
