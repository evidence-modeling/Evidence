import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  createStoryReceiptTrace,
  storyProjectionStepKey,
  type StoryFieldHop,
  type StoryProjection,
  type StoryScene,
} from '@evidence/model-core';
import type { AmountTraceView } from './StoryAmountTrace';
import { StoryReceiptTrace } from './StoryReceiptTrace';

type Focus = {
  key: string;
  timeline: string;
  field?: string;
  restore?: { scrollTop?: number; sourceIndex?: number };
};

export interface StoryReceiptNavigation {
  preview?: { scene: StoryScene; field?: string };
  receiptTrace: (scene: StoryScene) => ReactNode;
  resetReceiptNavigation: () => void;
  amountView?: AmountTraceView;
  setAmountView: (view?: AmountTraceView) => void;
  receiptForHop: (hop?: StoryFieldHop) => StoryScene | undefined;
  traceSourceAction: (
    hop: StoryFieldHop,
    index: number,
  ) => (() => void) | undefined;
}

export function useStoryScriptReceiptNavigation({
  projection,
  scenes,
  sourceStepRefs,
  timeline,
  currentScene,
  expandedStep,
  engineering,
  selectedField,
  revision,
  locationNonce,
  fieldReviewRequest,
  stepLabel,
  selectReceipt,
  canSelectStep,
  expandStep,
}: {
  projection?: StoryProjection;
  scenes: readonly StoryScene[];
  sourceStepRefs?: ReadonlySet<string>;
  timeline: RefObject<HTMLDivElement | null>;
  currentScene?: StoryScene;
  expandedStep?: number;
  engineering?: boolean;
  selectedField?: string;
  revision?: number;
  locationNonce?: number;
  fieldReviewRequest?: number;
  stepLabel: (scene: StoryScene) => string;
  selectReceipt: (scene: StoryScene, field?: string) => boolean | void;
  canSelectStep: boolean;
  expandStep: () => void;
}): StoryReceiptNavigation {
  const currentKey = currentScene && storyProjectionStepKey(currentScene);
  const [receiptTraceKey, setReceiptTraceKey] = useState<string>();
  const [amount, setAmount] = useState<{
    key: string;
    view: AmountTraceView;
  }>();
  const [navigation, setNavigation] = useState<{
    origin: string;
    field?: string;
    amount?: AmountTraceView;
    open: boolean;
    scrollTop?: number;
    sourceIndex?: number;
    target: string;
    targetField?: string;
    timeline: string;
    revision?: number;
    locationNonce?: number;
    fieldReviewRequest?: number;
  }>();
  const [focus, setFocus] = useState<Focus>();
  const sourceScenes = projection?.scenes ?? scenes;
  const priorScenes = projection?.receiptTrace?.prerequisiteScenes;
  const sceneAt = (key: string) =>
    sourceScenes.find((scene) => storyProjectionStepKey(scene) === key) ??
    priorScenes?.find((scene) => storyProjectionStepKey(scene) === key);
  const inTimeline = (key: string) =>
    (!sourceStepRefs || sourceStepRefs.has(key)) &&
    scenes.some((scene) => storyProjectionStepKey(scene) === key);
  const amountView =
    amount?.key === currentKey && amount?.view.field === selectedField
      ? amount?.view
      : undefined;
  const active =
    navigation &&
    navigation.timeline === currentKey &&
    navigation.revision === revision &&
    navigation.fieldReviewRequest === fieldReviewRequest &&
    (locationNonce === undefined ||
      locationNonce === navigation.locationNonce) &&
    inTimeline(navigation.origin) &&
    (navigation.target === currentKey || sceneAt(navigation.target))
      ? navigation
      : undefined;
  const preview =
    active && active.target !== currentKey ? sceneAt(active.target) : undefined;
  const receiptLinks = useMemo(
    () =>
      receiptTraceKey && projection
        ? createStoryReceiptTrace(projection)
        : undefined,
    [projection, receiptTraceKey],
  );

  const resetReceiptNavigation = () => {
    setNavigation(undefined);
    setReceiptTraceKey(undefined);
    setAmount(undefined);
    setFocus(undefined);
  };
  // A different workbench selection is not another hop in this receipt trail.
  useLayoutEffect(() => {
    setNavigation((current) =>
      current?.timeline === currentKey ? current : undefined,
    );
    setFocus((current) =>
      current?.timeline === currentKey ? current : undefined,
    );
    setAmount((current) => (current?.key === currentKey ? current : undefined));
    setReceiptTraceKey((current) =>
      current === currentKey ? current : undefined,
    );
  }, [currentKey]);
  useLayoutEffect(() => {
    if (
      navigation &&
      (revision !== navigation.revision ||
        fieldReviewRequest !== navigation.fieldReviewRequest ||
        (locationNonce !== undefined &&
          locationNonce !== navigation.locationNonce))
    )
      resetReceiptNavigation();
  }, [revision, locationNonce, fieldReviewRequest, navigation]);
  useLayoutEffect(() => {
    if (amount?.key === currentKey && amount && (!amountView || engineering))
      setAmount(undefined);
  }, [amount, amountView, currentKey, engineering]);

  // The authored timeline locates fields during layout; a receipt hop owns
  // focus after those layout effects have finished.
  useEffect(() => {
    if (
      !focus ||
      currentKey !== focus.timeline ||
      engineering ||
      expandedStep === undefined
    )
      return;
    const receipt = Array.from(
      timeline.current?.querySelectorAll<HTMLElement>(
        '[data-story-receipt-key]',
      ) ?? [],
    ).find(
      (node) =>
        node.dataset.storyReceiptKey === focus.key && !node.closest('[inert]'),
    );
    if (!receipt) return;
    const heading = receipt.querySelector<HTMLElement>(
      '[data-story-receipt-heading]',
    );
    const field =
      focus.field &&
      Array.from(
        receipt.querySelectorAll<HTMLElement>('[data-story-field]'),
      ).find(
        (node) =>
          node.dataset.storyField === focus.field ||
          node.dataset.storyFieldAlias === focus.field,
      );
    const trigger =
      focus.restore &&
      receipt.querySelector<HTMLElement>(
        focus.restore.sourceIndex === undefined
          ? '[data-story-receipt-trace-toggle]'
          : `[data-story-amount-source="${focus.restore.sourceIndex}"]`,
      );
    const target = trigger || field || heading;
    if (!focus.restore) target?.scrollIntoView?.({ block: 'nearest' });
    target?.focus({ preventScroll: true });
    if (focus.restore?.scrollTop !== undefined) {
      const scroller = timeline.current?.closest<HTMLElement>(
        '[data-story-scroll]',
      );
      if (scroller) scroller.scrollTop = focus.restore.scrollTop;
    }
    setFocus(undefined);
  }, [currentKey, engineering, expandedStep, focus, preview, timeline]);

  function returnToReceipt() {
    if (!active) return;
    const key = active.origin;
    const original = scenes.find(
      (scene) => storyProjectionStepKey(scene) === key,
    );
    if (!original || selectReceipt(original, active.field) === false) return;
    expandStep();
    setNavigation(undefined);
    setReceiptTraceKey(active.open ? key : undefined);
    setAmount(active.amount && { key, view: active.amount });
    setFocus({
      key,
      timeline: key,
      field: active.field,
      restore: {
        scrollTop: active.scrollTop,
        sourceIndex: active.sourceIndex,
      },
    });
  }
  function followReceipt(
    target: StoryScene,
    field?: string,
    sourceIndex?: number,
  ) {
    if (!currentScene || currentKey === undefined) return;
    const key = storyProjectionStepKey(target);
    if (active && key === active.origin && key !== active.target) {
      returnToReceipt();
      return;
    }
    const local =
      key === currentKey ||
      (canSelectStep &&
        inTimeline(key) &&
        (projection?.composed || target.origin === 'local'));
    const origin = active ?? {
      origin: currentKey,
      field: selectedField,
      amount: amountView,
      open: receiptTraceKey === currentKey,
      scrollTop: timeline.current?.closest('[data-story-scroll]')?.scrollTop,
      sourceIndex,
      revision,
      locationNonce,
      fieldReviewRequest,
    };
    if (local && selectReceipt(target, field) === false) return;
    expandStep();
    setReceiptTraceKey(undefined);
    setAmount(undefined);
    const next = local ? key : currentKey;
    setNavigation({
      ...origin,
      target: key,
      targetField: field,
      timeline: next,
    });
    setFocus({ key, field, timeline: next });
  }
  function receiptForHop(hop?: StoryFieldHop) {
    if (!hop || hop.origin === 'fixture' || hop.stepIndex === undefined)
      return undefined;
    const matches = ({ stepIndex, activity }: StoryScene) =>
      stepIndex === hop.stepIndex &&
      activity.workObject.entityId === hop.entityId;
    const source = sourceScenes.find(matches) ?? priorScenes?.find(matches);
    const hasField = (fields: StoryScene['documentCard']['submittedFields']) =>
      fields.some(
        ({ name, internalIdentifier }) =>
          name === hop.fieldName && !internalIdentifier,
      );
    return source &&
      (hasField(source.documentCard.submittedFields) ||
        hasField(source.documentCard.systemFields))
      ? source
      : undefined;
  }
  const receiptTrace = (scene: StoryScene) => {
    if (!projection && active?.target !== storyProjectionStepKey(scene)) return;
    const key = storyProjectionStepKey(scene);
    return (
      <StoryReceiptTrace
        scene={scene}
        scope={projection?.storyTitle ?? ''}
        structural={projection?.source === 'structural'}
        open={receiptTraceKey === key}
        onOpenChange={(open) => setReceiptTraceKey(open ? key : undefined)}
        links={(direction) => receiptLinks?.links(key, direction) ?? []}
        stepLabel={stepLabel}
        onFollow={(key) => {
          const target = receiptLinks?.scene(key);
          if (target) followReceipt(target);
        }}
        onReturn={active?.target === key ? returnToReceipt : undefined}
      />
    );
  };
  return {
    preview: preview && { scene: preview, field: active?.targetField },
    receiptTrace,
    resetReceiptNavigation,
    amountView,
    setAmountView: (view?: AmountTraceView) =>
      setAmount(view && currentKey ? { key: currentKey, view } : undefined),
    receiptForHop,
    traceSourceAction: (hop: StoryFieldHop, index: number) => {
      const source = receiptForHop(hop);
      return source
        ? () => followReceipt(source, hop.fieldName, index)
        : undefined;
    },
  };
}
