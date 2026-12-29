import {
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type UIEvent,
} from 'react';
import {
  storyProjectionStepKey,
  type StoryProjectionDiff,
  type StoryScene,
} from '@evidence/model-core';
import type { Assumption } from '@evidence/schema';
import type { StoryLocationRequest } from '../../model/storyLocation';
import type { StoryPlaybackController } from '../../state/useStoryPlayback';
import { revealContractField } from './StoryLensSlot';

type SetSystemFields = (state: { sceneKey: string; open: boolean }) => void;

type ReadingPositionOptions = {
  playback: StoryPlaybackController;
  activeStep?: number;
  collapsed: boolean;
  scrollPositions: RefObject<Map<string, number>>;
  reviewJump?: StoryLocationRequest;
  onReviewLocated?: (nonce: number) => void;
  onReviewStep?: (flowId: string, stepRef: string) => boolean;
  setSystemFields: SetSystemFields;
  diff?: StoryProjectionDiff;
  assumptions?: readonly Assumption[];
  disputes?: NonNullable<StoryPlaybackController['projection']>['disputes'];
};

const noScenes: readonly StoryScene[] = [];

export function useStoryDrawerReadingPosition({
  playback,
  activeStep,
  collapsed,
  scrollPositions,
  reviewJump,
  onReviewLocated,
  onReviewStep,
  setSystemFields,
  diff,
  assumptions,
  disputes,
}: ReadingPositionOptions) {
  const [stepJump, setStepJump] = useState<{
    flowId: string;
    stepRef: string;
  }>();
  const scrollRoot = useRef<HTMLDivElement | null>(null);
  const rememberReadingOffset = useRef<() => void>(undefined);
  const consumedJumpRef = useRef<number>(undefined);
  const readingAnchor = useRef<{
    flow: string;
    key: string;
    offset: number;
    projection: StoryPlaybackController['projection'];
  }>(undefined);
  const [lostAnchor, setLostAnchor] = useState<string>();
  const scrollKey = playback.activeFlowId ?? '';
  const { step, activeFlowId, projection, loading, stale, jumpToStep } =
    playback;
  const positionKey = JSON.stringify([activeFlowId, step?.ref]);
  const scenes = projection?.scenes ?? noScenes;
  // Automatic landing and whole-story selection pick a cursor, not evidence.
  const request =
    reviewJump &&
    reviewJump.flowId === activeFlowId &&
    !reviewJump.storyOnly &&
    reviewJump.source !== 'initial' &&
    reviewJump.source !== 'draft_landing'
      ? reviewJump
      : undefined;
  useLayoutEffect(() => {
    const root = scrollRoot.current;
    if (!root || !projection || projection.flowId !== scrollKey) return;
    const previous = readingAnchor.current;
    if (previous?.flow !== scrollKey)
      root.scrollTop = scrollPositions.current.get(positionKey) ?? 0;
    const anchor =
      root.querySelector<HTMLElement>(`[data-story-step="${activeStep}"]`) ??
      root.querySelector<HTMLElement>('[data-story-step][aria-current="step"]');
    const navigationPending =
      request && request.nonce !== consumedJumpRef.current;
    if (previous?.flow === scrollKey && !navigationPending) {
      const matching = Array.from(
        root.querySelectorAll<HTMLElement>('[data-story-step-key]'),
      ).find((element) => element.dataset.storyStepKey === previous.key);
      if (
        matching &&
        (matching === anchor || previous.projection !== projection)
      ) {
        const offset =
          matching.getBoundingClientRect().top -
          root.getBoundingClientRect().top;
        root.scrollTop += offset - previous.offset;
        scrollPositions.current.set(positionKey, root.scrollTop);
      } else if (
        !matching &&
        !projection.scenes.some(
          (scene) => storyProjectionStepKey(scene) === previous.key,
        )
      ) {
        setLostAnchor(scrollKey);
      }
    }
    if (!anchor?.dataset.storyStepKey) return;
    const key = anchor.dataset.storyStepKey;
    let width = root.clientWidth;
    const offset = () =>
      anchor.getBoundingClientRect().top - root.getBoundingClientRect().top;
    const remember = () => {
      readingAnchor.current = {
        flow: scrollKey,
        key,
        offset: offset(),
        projection,
      };
    };
    remember();
    rememberReadingOffset.current = () => {
      if (root.clientWidth === width) remember();
    };
    const observer = new ResizeObserver(() => {
      const measuredWidth = root.clientWidth;
      if (!measuredWidth || measuredWidth === width || !anchor.isConnected)
        return;
      width = measuredWidth;
      const saved = readingAnchor.current;
      if (saved?.flow === scrollKey && saved.key === key)
        root.scrollTop += offset() - saved.offset;
      remember();
      scrollPositions.current.set(positionKey, root.scrollTop);
    });
    observer.observe(root);
    return () => {
      observer.disconnect();
      rememberReadingOffset.current = undefined;
    };
  }, [
    activeStep,
    projection,
    request,
    scrollKey,
    positionKey,
    scrollPositions,
    diff,
    assumptions,
    disputes,
  ]);
  const [consumedReviewJump, setConsumedReviewJump] = useState<number>();
  const [locationStatus, setLocationStatus] = useState<{
    nonce: number;
    text: string;
  }>();
  const pendingReview =
    request && request.nonce !== consumedReviewJump && !loading && !stale
      ? request
      : undefined;
  const reviewScene = pendingReview?.stepKey
    ? scenes.find(
        (scene) => storyProjectionStepKey(scene) === pendingReview.stepKey,
      )
    : undefined;
  const pendingStep =
    stepJump &&
    stepJump.flowId === activeFlowId &&
    stepJump.stepRef === step?.ref
      ? stepJump
      : undefined;
  const jumpSequence = reviewScene?.stepIndex ?? (pendingStep && activeStep);
  const selectStep = (sequence: number) => {
    const target = scenes.find(({ stepIndex }) => stepIndex === sequence);
    if (!activeFlowId || !target) return;
    const stepRef = storyProjectionStepKey(target);
    if (onReviewStep) {
      if (!onReviewStep(activeFlowId, stepRef)) return;
    } else jumpToStep(sequence);
    return { flowId: activeFlowId, stepRef };
  };
  const jumpToScene = (sequence: number) => {
    const selected = selectStep(sequence);
    if (selected) setStepJump(selected);
  };
  useLayoutEffect(() => {
    if (
      collapsed ||
      !projection ||
      loading ||
      stale ||
      (!pendingStep && !pendingReview)
    )
      return;
    const root = scrollRoot.current;
    if (!root) return;
    const scene = root.querySelector<HTMLElement>(
      `[data-story-step="${jumpSequence}"]`,
    );
    if (jumpSequence !== undefined && !scene) return;
    const fromHistory = pendingReview?.source === 'history';
    if (fromHistory && reviewScene) {
      const saved = scrollPositions.current.get(positionKey);
      if (saved !== undefined) root.scrollTop = saved;
    }
    let target = scene ?? undefined;
    let status: string | undefined;
    const field = pendingReview?.fieldName;
    const item = pendingReview?.item;
    if (field) {
      target = Array.from(
        scene?.querySelectorAll<HTMLElement>('[data-story-field]') ?? [],
      ).find(
        (element) =>
          (element.dataset.storyField === field ||
            element.dataset.storyFieldAlias === field) &&
          !element.closest('[inert]'),
      );
      if (target?.closest('[data-story-lens="engineering"]'))
        revealContractField(target);
      if (!target) status = '此字段已变化，已保留在当前步骤。';
    } else if (item) {
      const attribute =
        item.kind === 'assumption' ? 'data-assumption-id' : 'data-dispute-id';
      const selector =
        item.kind === 'assumption'
          ? '[data-assumption-id]'
          : '[data-dispute-id]';
      target = Array.from(
        scene?.querySelectorAll<HTMLElement>(selector) ?? [],
      ).find(
        (element) =>
          element.getAttribute(attribute) === item.id &&
          !element.closest('[inert]'),
      );
      if (!target) status = '这条待办已变化，请重新打开。';
    } else if (pendingReview?.engineering) {
      target =
        scene?.querySelector<HTMLElement>('[data-engineering-contract]') ??
        scene ??
        undefined;
    }
    if (pendingReview?.stepKey && !reviewScene) {
      target =
        root.querySelector<HTMLElement>(
          '[data-story-step][aria-current="step"]',
        ) ?? undefined;
      status ??= '此步骤已变化，请重新选择。';
    }
    target ??= scene ?? root;
    const viewport = root.getBoundingClientRect();
    const card = scene?.getBoundingClientRect();
    const targetBounds = target.getBoundingClientRect();
    const action =
      item && target.querySelector<HTMLElement>('button:not(:disabled)');
    const actionBounds = action ? action.getBoundingClientRect() : undefined;
    const bounds =
      card && card.height <= viewport.height
        ? card
        : targetBounds.height > viewport.height && actionBounds
          ? { top: targetBounds.top, bottom: actionBounds.bottom }
          : targetBounds;
    if (bounds.bottom - bounds.top > viewport.height) {
      root.scrollTop +=
        (actionBounds?.bottom ?? bounds.top) -
        (actionBounds ? viewport.bottom : viewport.top);
    } else if (bounds.top < viewport.top)
      root.scrollTop += bounds.top - viewport.top;
    else if (bounds.bottom > viewport.bottom)
      root.scrollTop += bounds.bottom - viewport.bottom;
    if (
      pendingStep ||
      fromHistory ||
      field ||
      item ||
      pendingReview?.source === 'diagnostic' ||
      pendingReview?.source === 'receipt' ||
      pendingReview?.source === 'command'
    )
      target.focus({ preventScroll: true });
    if (pendingStep) setStepJump(undefined);
    if (pendingReview) {
      if (status)
        setLocationStatus({ nonce: pendingReview.nonce, text: status });
      consumedJumpRef.current = pendingReview.nonce;
      setConsumedReviewJump(pendingReview.nonce);
      rememberReadingOffset.current?.();
      if (!status && item) onReviewLocated?.(pendingReview.nonce);
      setLostAnchor(undefined);
      if (
        reviewScene?.documentCard.systemFields.some(
          ({ name }) => name === field,
        )
      )
        setSystemFields({
          sceneKey: JSON.stringify([projection.flowId, pendingReview.stepKey]),
          open: true,
        });
    }
  }, [
    collapsed,
    projection,
    loading,
    stale,
    jumpSequence,
    pendingStep,
    pendingReview,
    onReviewLocated,
    reviewScene,
    setSystemFields,
    positionKey,
    scrollPositions,
  ]);
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    if (projection?.flowId === scrollKey)
      scrollPositions.current.set(positionKey, event.currentTarget.scrollTop);
    rememberReadingOffset.current?.();
  };
  return {
    scrollRoot,
    onScroll,
    selectStep,
    jumpToScene,
    jumpSequence,
    location: request,
    revealField: pendingReview?.fieldName,
    anchorLost: lostAnchor === scrollKey,
    locationStatus:
      request && locationStatus?.nonce === request.nonce
        ? locationStatus.text
        : undefined,
  };
}
