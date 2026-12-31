import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type RefObject,
} from 'react';
import {
  createStoryReceiptTrace,
  storyProjectionStepKey,
  type StoryProjection,
  type StoryScene,
} from '@evidence/model-core';
import { StoryReceiptTrace } from './StoryReceiptTrace';

export function useStoryScriptReceiptNavigation({
  projection,
  timeline,
  currentKey,
  expandedStep,
  engineering,
  selectedField,
  stepLabel,
  onActiveStep,
  onReturnToStep,
  expandStep,
}: {
  projection?: StoryProjection;
  timeline: RefObject<HTMLDivElement | null>;
  currentKey?: string;
  expandedStep?: number;
  engineering?: boolean;
  selectedField?: string;
  stepLabel: (scene: StoryScene) => string;
  onActiveStep?: (sequence: number) => boolean | void;
  onReturnToStep: (scene: StoryScene, field?: string) => boolean | void;
  expandStep: () => void;
}) {
  const scenes = projection?.scenes ?? [];
  const [receiptTraceKey, setReceiptTraceKey] = useState<string>();
  const [receiptNavigation, setReceiptNavigation] = useState<{
    origin: string;
    field?: string;
    scrollTop?: number;
    target: string;
    timeline: string;
  }>();
  const [receiptTraceFocus, setReceiptTraceFocus] = useState<{
    key: string;
    target: 'heading' | 'toggle';
    scrollTop?: number;
  }>();
  const tracingReceipts =
    receiptTraceKey !== undefined || receiptNavigation !== undefined;
  const receiptLinks = useMemo(
    () =>
      tracingReceipts && projection
        ? createStoryReceiptTrace(projection)
        : undefined,
    [projection, tracingReceipts],
  );
  const activeReceiptNavigation =
    receiptNavigation?.timeline === currentKey ? receiptNavigation : undefined;
  const previewReceipt =
    activeReceiptNavigation && activeReceiptNavigation.target !== currentKey
      ? receiptLinks?.scene(activeReceiptNavigation.target)
      : undefined;
  useLayoutEffect(() => {
    setReceiptNavigation((navigation) =>
      navigation?.timeline === currentKey ? navigation : undefined,
    );
  }, [currentKey]);
  useLayoutEffect(() => {
    if (!receiptTraceFocus || engineering || expandedStep === undefined) return;
    const receipt = Array.from(
      timeline.current?.querySelectorAll<HTMLElement>(
        '[data-story-receipt-key]',
      ) ?? [],
    ).find((node) => node.dataset.storyReceiptKey === receiptTraceFocus.key);
    const target = receipt?.querySelector<HTMLElement>(
      receiptTraceFocus.target === 'heading'
        ? '[data-story-receipt-heading]'
        : '[data-story-receipt-trace-toggle]',
    );
    if (!target) return;
    if (receiptTraceFocus.scrollTop === undefined)
      target.scrollIntoView?.({ block: 'nearest' });
    target.focus({ preventScroll: true });
    if (receiptTraceFocus.scrollTop === undefined)
      setReceiptTraceFocus(undefined);
  }, [
    currentKey,
    engineering,
    expandedStep,
    previewReceipt,
    receiptTraceFocus,
    timeline,
  ]);
  useEffect(() => {
    if (
      receiptTraceFocus?.target !== 'toggle' ||
      receiptTraceFocus.key !== currentKey ||
      expandedStep === undefined ||
      engineering ||
      receiptTraceFocus.scrollTop === undefined
    )
      return;
    const scroll = timeline.current?.closest<HTMLElement>(
      '[data-story-scroll]',
    );
    if (scroll) scroll.scrollTop = receiptTraceFocus.scrollTop;
    setReceiptTraceFocus(undefined);
  }, [currentKey, engineering, expandedStep, receiptTraceFocus, timeline]);
  const followReceipt = (target: string) => {
    if (!currentKey || !receiptLinks?.scene(target)) return;
    if (target === activeReceiptNavigation?.origin) {
      returnToReceipt();
      return;
    }
    const local = scenes.find(
      (scene) => storyProjectionStepKey(scene) === target,
    );
    if (
      local &&
      target !== currentKey &&
      onActiveStep?.(local.stepIndex) === false
    )
      return;
    expandStep();
    setReceiptTraceKey(undefined);
    const origin = activeReceiptNavigation ?? {
      origin: currentKey,
      field: selectedField,
      scrollTop: timeline.current?.closest('[data-story-scroll]')?.scrollTop,
    };
    setReceiptNavigation({
      ...origin,
      target,
      timeline: local && onActiveStep ? target : currentKey,
    });
    setReceiptTraceFocus({ key: target, target: 'heading' });
  };
  const returnToReceipt = () => {
    if (!activeReceiptNavigation) return;
    const { origin, field, scrollTop } = activeReceiptNavigation;
    const original = scenes.find(
      (scene) => storyProjectionStepKey(scene) === origin,
    );
    if (!original) return;
    if (onReturnToStep(original, field) === false) return;
    expandStep();
    setReceiptNavigation(undefined);
    setReceiptTraceKey(origin);
    setReceiptTraceFocus({ key: origin, target: 'toggle', scrollTop });
  };
  const receiptTrace = (scene: StoryScene) => {
    if (!projection) return;
    const key = storyProjectionStepKey(scene);
    return (
      <StoryReceiptTrace
        scene={scene}
        scope={projection.storyTitle}
        structural={projection.source === 'structural'}
        open={receiptTraceKey === key}
        onOpenChange={(open) => {
          setReceiptTraceKey(open ? key : undefined);
        }}
        links={(direction) => receiptLinks?.links(key, direction) ?? []}
        stepLabel={stepLabel}
        onFollow={followReceipt}
        onReturn={
          activeReceiptNavigation?.target === key ? returnToReceipt : undefined
        }
      />
    );
  };
  const resetReceiptNavigation = () => {
    setReceiptNavigation(undefined);
    setReceiptTraceKey(undefined);
  };
  return { previewReceipt, receiptTrace, resetReceiptNavigation };
}
