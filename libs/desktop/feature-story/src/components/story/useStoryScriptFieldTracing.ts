import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  storyProjectionStepKey,
  type StoryFieldHop,
  type StoryScene,
} from '@evidence/model-core';
import type { StoryLocation } from '../../model/storyLocation';
import { storyReviewFieldName } from './StoryFieldReview';

type Trace = { key: string; field?: string };

export interface StorySceneFieldTracing {
  selectedField?: string;
  activeField?: string;
  engineeringTrace?: Trace;
  reviewRequested: boolean;
  onReviewHandled: () => void;
  requestReview: () => void;
  selectField: (field: string) => void;
  selectReceiptField: (field: string) => void;
  viewSource?: (field: string) => void;
  traceField?: (field: string) => void;
  traceSelectedField?: () => void;
  traceSourceAction: (hop: StoryFieldHop) => (() => boolean) | undefined;
  receiptForHop: (hop?: StoryFieldHop) => StoryScene | undefined;
  onTraceComplete: () => void;
}

type FieldTracingOptions = {
  controlled?: {
    stepKey?: string;
    field?: string;
    select: (key: string, field?: string) => void;
  };
  flowId: string;
  scenes: readonly StoryScene[];
  timeline: RefObject<HTMLDivElement | null>;
  currentScene?: StoryScene;
  currentKey?: string;
  currentStep?: number;
  expandedStep?: number;
  engineering?: boolean;
  location?: StoryLocation & { nonce: number };
  fieldReviewRequest?: number;
  onActiveFieldChange?: (fieldName?: string) => void;
  onActiveStep?: (sequence: number) => boolean | void;
  onVisitField?: (fieldName: string) => void;
  onOpenEngineering?: () => void;
  onOpenBusiness?: () => void;
  expandStep: () => void;
  onSystemFieldsChange: (state: { sceneKey: string; open: boolean }) => void;
};

export function useStoryScriptFieldTracing({
  controlled,
  flowId,
  scenes,
  timeline,
  currentScene,
  currentKey,
  currentStep,
  expandedStep,
  engineering,
  location,
  fieldReviewRequest,
  onActiveFieldChange,
  onActiveStep,
  onVisitField,
  onOpenEngineering,
  onOpenBusiness,
  expandStep,
  onSystemFieldsChange,
}: FieldTracingOptions) {
  const [trace, setTrace] = useState<Trace>();
  const [receiptFocus, setReceiptFocus] = useState<{
    key: string;
    field: string;
    reveal?: true;
  }>();
  const [selected, setSelected] = useState<{
    key: string;
    field?: string;
    nonce?: number;
  }>();
  const seenFieldReview = useRef(fieldReviewRequest);
  const [requestedFieldStep, setRequestedFieldStep] = useState<string>();
  const handleFieldReviewRequest = useCallback(
    () => setRequestedFieldStep(undefined),
    [],
  );
  const fieldAt = (key: string) =>
    controlled
      ? currentKey === key
        ? controlled.field
        : undefined
      : selected?.key === key && selected.nonce === location?.nonce
        ? selected.field
        : location?.stepKey === key && location.flowId === flowId
          ? location.fieldName
          : undefined;
  const activeField =
    currentScene && currentKey !== undefined
      ? storyReviewFieldName(currentScene, fieldAt(currentKey))
      : undefined;
  const reportActiveField = useEffectEvent((field?: string) =>
    onActiveFieldChange?.(field),
  );
  useEffect(() => {
    reportActiveField(activeField);
  }, [activeField, currentKey, flowId]);
  useLayoutEffect(() => {
    if (!fieldReviewRequest || seenFieldReview.current === fieldReviewRequest) {
      setRequestedFieldStep((key) => (key === currentKey ? key : undefined));
      return;
    }
    seenFieldReview.current = fieldReviewRequest;
    setRequestedFieldStep(currentKey);
    if (currentKey !== undefined) expandStep();
  }, [currentKey, fieldReviewRequest, expandStep]);
  const stepKey = controlled?.stepKey ?? currentKey;
  useLayoutEffect(() => {
    if (
      !receiptFocus ||
      engineering ||
      expandedStep !== currentStep ||
      receiptFocus.key !== currentKey
    )
      return;
    const step = Array.from(
      timeline.current?.querySelectorAll<HTMLElement>(
        '[data-story-step-key]',
      ) ?? [],
    ).find((element) => element.dataset.storyStepKey === stepKey);
    const field = Array.from(
      step?.querySelectorAll<HTMLElement>(
        '[data-story-lens="business"] [data-story-field]',
      ) ?? [],
    ).find(
      (element) =>
        element.dataset.storyField === receiptFocus.field ||
        element.dataset.storyFieldAlias === receiptFocus.field,
    );
    const target = field ?? step;
    if (receiptFocus.reveal) target?.scrollIntoView?.({ block: 'nearest' });
    target?.focus({ preventScroll: true });
    setReceiptFocus(undefined);
  }, [
    currentKey,
    currentStep,
    engineering,
    expandedStep,
    receiptFocus,
    stepKey,
    timeline,
  ]);
  const receiptForHop = (hop?: StoryFieldHop) => {
    if (!hop || hop.origin === 'fixture' || hop.stepIndex === undefined) return;
    const source = scenes.find(
      ({ stepIndex, activity }) =>
        stepIndex === hop.stepIndex &&
        activity.workObject.entityId === hop.entityId,
    );
    if (!source) return;
    const { submittedFields, systemFields } = source.documentCard;
    const hasField = [submittedFields, systemFields].some((fields) =>
      fields.some(
        ({ name, internalIdentifier }) =>
          name === hop.fieldName && !internalIdentifier,
      ),
    );
    return hasField ? source : undefined;
  };
  const selectReceiptField = (receipt: StoryScene, field: string) => {
    const receiptKey = storyProjectionStepKey(receipt);
    if (controlled) controlled.select(receiptKey, field);
    else setSelected({ key: receiptKey, field, nonce: location?.nonce });
    if (receipt.documentCard.systemFields.some(({ name }) => name === field))
      onSystemFieldsChange({
        sceneKey: JSON.stringify([flowId, receiptKey]),
        open: true,
      });
  };
  return (scene: StoryScene, open: boolean): StorySceneFieldTracing => {
    const key = storyProjectionStepKey(scene);
    const selectedField = fieldAt(key);
    return {
      selectedField,
      activeField,
      engineeringTrace: open && trace?.key === key ? trace : undefined,
      reviewRequested: requestedFieldStep === key,
      onReviewHandled: handleFieldReviewRequest,
      requestReview: () => {
        setRequestedFieldStep(key);
      },
      selectField: (field) => {
        const next = selectedField === field ? undefined : field;
        if (controlled) controlled.select(key, next);
        else setSelected({ key, field: next, nonce: location?.nonce });
      },
      selectReceiptField: (field) => selectReceiptField(scene, field),
      viewSource:
        !engineering || onOpenBusiness
          ? (field) => {
              onVisitField?.(field);
              selectReceiptField(scene, field);
              setReceiptFocus({ key, field });
              if (engineering) onOpenBusiness?.();
            }
          : undefined,
      traceField:
        onOpenEngineering &&
        ((field) => {
          onVisitField?.(field);
          if (controlled) controlled.select(key, field);
          else setSelected({ key, field, nonce: location?.nonce });
          setTrace({ key, field });
          onOpenEngineering();
        }),
      traceSelectedField:
        onOpenEngineering &&
        (() => {
          setTrace({ key, field: selectedField });
          onOpenEngineering();
        }),
      traceSourceAction: (hop) => {
        const source = receiptForHop(hop);
        if (!source || (source !== scene && !onActiveStep)) return;
        return () => {
          if (source !== scene && onActiveStep?.(source.stepIndex) === false)
            return false;
          expandStep();
          selectReceiptField(source, hop.fieldName);
          setReceiptFocus({
            key: storyProjectionStepKey(source),
            field: hop.fieldName,
            reveal: true,
          });
          return true;
        };
      },
      receiptForHop,
      onTraceComplete: () => setTrace(undefined),
    };
  };
}
