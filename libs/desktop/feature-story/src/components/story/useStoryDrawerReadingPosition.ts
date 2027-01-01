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
import type { StoryReadingHost } from './StoryScriptView';

type SetSystemFields = (state: { sceneKey: string; open: boolean }) => void;

type ReadingPositionOptions = {
  authored?: StoryReadingHost;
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
  authored,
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
  const localRoot = useRef<HTMLDivElement | null>(null);
  const scrollRoot = authored?.scroller ?? localRoot;
  const rememberReadingOffset = useRef<() => void>(undefined);
  const consumedJumpRef = useRef<number>(undefined);
  const readingAnchor = useRef<{
    flow: string;
    key: string;
    offset: number;
    projection: StoryPlaybackController['projection'];
  }>(undefined);
  const [lostAnchor, setLostAnchor] = useState<string>();
  const { step, activeFlowId, loading, stale, jumpToStep } = playback;
  const scrollKey = authored?.id ?? activeFlowId ?? '';
  const projection =
    activeFlowId === scrollKey ? playback.projection : undefined;
  const selected = authored?.current;
  const executionRefs = authored?.executionRefs;
  const selectedSequence = selected?.operation?.sequence;
  const positionKey = JSON.stringify([scrollKey, selected?.key ?? step?.ref]);
  const scenes = projection?.scenes ?? noScenes;
  const request =
    reviewJump &&
    reviewJump.flowId === scrollKey &&
    (!authored ||
      reviewJump.item ||
      ['history', 'diagnostic', 'receipt'].includes(reviewJump.source)) &&
    !reviewJump.storyOnly &&
    reviewJump.source !== 'initial' &&
    reviewJump.source !== 'draft_landing'
      ? reviewJump
      : undefined;
  useLayoutEffect(() => {
    const root = scrollRoot.current;
    if (!root || (!executionRefs && projection?.flowId !== scrollKey)) return;
    const previous = readingAnchor.current;
    if (previous?.flow !== scrollKey)
      root.scrollTop = scrollPositions.current.get(positionKey) ?? 0;
    const anchor =
      root.querySelector<HTMLElement>(
        `[data-story-step="${selectedSequence ?? activeStep}"]`,
      ) ??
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
        !executionRefs?.has(previous.key) &&
        !projection?.scenes.some(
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
    selectedSequence,
    scrollRoot,
    executionRefs,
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
    const targetRow =
      reviewScene &&
      selected &&
      executionRefs?.get(selected.key) === storyProjectionStepKey(reviewScene)
        ? selected
        : undefined;
    const scene = root.querySelector<HTMLElement>(
      `[data-story-step="${targetRow?.operation?.sequence ?? jumpSequence}"]`,
    );
    if (
      executionRefs &&
      reviewScene &&
      (!targetRow ||
        !scene?.querySelector('[data-story-step-toggle][aria-expanded="true"]'))
    )
      return;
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
      if (target?.closest('[data-story-lens="engineering"]')) {
        revealContractField(target);
        if (targetRow)
          target =
            target.querySelector<HTMLElement>('button[aria-pressed="true"]') ??
            target;
      }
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
    selected,
    executionRefs,
    scrollRoot,
    pendingStep,
    pendingReview,
    onReviewLocated,
    reviewScene,
    setSystemFields,
    positionKey,
    scrollPositions,
  ]);
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    if (authored || projection?.flowId === scrollKey)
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
