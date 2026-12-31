import { useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import {
  createStoryReceiptTrace,
  storyProjectionStepKey,
  type BusinessStoryProjection,
  type StoryScene,
} from '@evidence/model-core';
import { StoryReceiptTrace } from './StoryReceiptTrace';

export function useStoryScriptReceiptNavigation({
  projection,
  timeline,
  currentKey,
  expandedStep,
  engineering,
  stepLabel,
  onActiveStep,
  expandStep,
}: {
  projection?: BusinessStoryProjection;
  timeline: RefObject<HTMLDivElement | null>;
  currentKey?: string;
  expandedStep?: number;
  engineering?: boolean;
  stepLabel: (scene: StoryScene) => string;
  onActiveStep?: (sequence: number) => boolean | void;
  expandStep: () => void;
}) {
  const scenes = projection?.scenes ?? [];
  const [receiptTraceKey, setReceiptTraceKey] = useState<string>();
  const [receiptNavigation, setReceiptNavigation] = useState<{
    origin: string;
    target: string;
    timeline: string;
  }>();
  const [receiptTraceFocus, setReceiptTraceFocus] = useState<{
    key: string;
    target: 'heading' | 'toggle';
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
    target.scrollIntoView?.({ block: 'nearest' });
    target.focus({ preventScroll: true });
    setReceiptTraceFocus(undefined);
  }, [
    currentKey,
    engineering,
    expandedStep,
    previewReceipt,
    receiptTraceFocus,
    timeline,
  ]);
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
    setReceiptNavigation({
      origin: activeReceiptNavigation?.origin ?? currentKey,
      target,
      timeline: local && onActiveStep ? target : currentKey,
    });
    setReceiptTraceFocus({ key: target, target: 'heading' });
  };
  const returnToReceipt = () => {
    if (!activeReceiptNavigation) return;
    const { origin } = activeReceiptNavigation;
    const original = scenes.find(
      (scene) => storyProjectionStepKey(scene) === origin,
    );
    if (!original) return;
    if (origin !== currentKey && onActiveStep?.(original.stepIndex) === false)
      return;
    expandStep();
    setReceiptNavigation(undefined);
    setReceiptTraceKey(origin);
    setReceiptTraceFocus({ key: origin, target: 'toggle' });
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
