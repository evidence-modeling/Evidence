import { BookOpen, MessageSquare } from 'lucide-react';
import type {
  StoryLocation,
  ViewStoryConcept,
} from '../../model/storyLocation';
import { storyStepHeading } from '../../model/storyPresentation';
import type { RenameSemanticTerm } from './SemanticTermChip';
import {
  Fragment,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  createStoryReceiptTrace,
  storyProjectionStepKey,
  type BusinessStoryProjection,
  type FlowGapSlot,
  type StoryFieldHop,
  type StoryProjectionDiff,
  type StoryScene,
} from '@evidence/model-core';
import { Button, Card, DisclosureContent, cn } from '@evidence/desktop-ui-kit';
import type { Assumption, Storytelling } from '@evidence/schema';
import {
  StoryRetelling,
  narrativeLines,
  type Correction,
  type RetellingReview,
} from './StoryRetelling';
import { AssumptionCard } from './AssumptionCard';
import type { ObserveStoryTraceHop } from './StoryAmountTrace';
import { StoryFieldReview, storyReviewFieldName } from './StoryFieldReview';
import { BusinessChangesTable, StorySceneSheet } from './StorySceneSheet';
import { PictogramSentenceRow } from './PictogramSentenceRow';
import { StoryLensSlot } from './StoryLensSlot';
import { StoryReceiptTrace } from './StoryReceiptTrace';
import { StepEngineeringXRay } from './StepEngineeringXRay';

export interface StoryEngineeringNavigation {
  visible: boolean;
  selectedField?: string;
  trace?: { field?: string };
  onSelectField: (field: string) => void;
  onBackToReceipt?: (field?: string) => void;
  onComment?: (field: string) => void;
  onDispute?: (field: string) => void;
  onViewConcept?: (field: string) => void;
}

export function StoryScriptView({
  projection,
  storytelling = projection.storytelling,
  onCorrect,
  retellingReview,
  activeStep,
  stepFocusVersion,
  jumpStep,
  location,
  onOpenEngineering,
  onOpenBusiness,
  revealVersion,
  onInteraction,
  disputeCounts,
  revealField,
  fieldReviewRequest,
  onActiveFieldChange,
  onVisitField,
  onTraceHop,
  onViewConcept,
  hasConceptField,
  glossaryOpen,
  onActiveStep,
  onComment,
  diff,
  assumptions = projection.assumptions,
  assumptionStepKeys,
  onResolveAssumption,
  onDiscussReview,
  busy,
  engineering,
  renderEngineering,
  stepBlockLabel,
  renderDiagnostics,
  onRename,
  onDispute,
  onQuestion,
  renderDisputes,
  renderWhatIf,
  onGapSlot,
  exampleGapRange,
  systemFields,
  onSystemFieldsChange,
}: {
  projection: BusinessStoryProjection;
  storytelling?: Storytelling;
  onCorrect?: (value: Correction) => Promise<boolean>;
  retellingReview?: RetellingReview;
  activeStep?: number;
  stepFocusVersion?: number;
  jumpStep?: number;
  location?: StoryLocation & { nonce: number };
  onOpenEngineering?: () => void;
  onOpenBusiness?: () => void;
  revealVersion?: number;
  onInteraction?: () => void;
  disputeCounts?: ReadonlyMap<number, readonly unknown[]>;
  revealField?: string;
  fieldReviewRequest?: number;
  onActiveFieldChange?: (fieldName?: string) => void;
  onVisitField?: (fieldName: string) => void;
  onTraceHop?: ObserveStoryTraceHop;
  onViewConcept?: ViewStoryConcept;
  hasConceptField?: (entityId: string, fieldName: string) => boolean;
  glossaryOpen?: boolean;
  onActiveStep?: (sequence: number) => boolean | void;
  onComment?: (
    scene: StoryScene,
    fieldName?: string,
    immediate?: boolean,
  ) => void;
  diff?: StoryProjectionDiff;
  assumptions?: readonly Assumption[];
  assumptionStepKeys?: ReadonlyMap<string, string>;
  onResolveAssumption?: (resolution: {
    id: string;
    action: 'confirm' | 'reopen';
  }) => void;
  onDiscussReview?: (item: Assumption, scene?: StoryScene) => void;
  busy?: boolean;
  engineering?: boolean;
  onRename?: RenameSemanticTerm;
  onDispute?: (scene: StoryScene, fieldName: string) => void;
  onQuestion?: (scene: StoryScene, fieldName: string) => void;
  renderDisputes?: (scene: StoryScene) => ReactNode;
  renderWhatIf?: (scene: StoryScene, actions: ReactNode) => ReactNode;
  onGapSlot?: (slot: FlowGapSlot) => void;
  exampleGapRange?: { fromStep: number; toStep: number };
  systemFields?: ReadonlyMap<string, boolean>;
  onSystemFieldsChange: (state: { sceneKey: string; open: boolean }) => void;
  renderEngineering?: (
    scene: StoryScene,
    navigation: StoryEngineeringNavigation,
  ) => ReactNode;
  stepBlockLabel?: (sequence: number) => string | undefined;
  renderDiagnostics?: (scene: StoryScene, blocking: boolean) => ReactNode;
}) {
  const contentId = useId();
  const timeline = useRef<HTMLDivElement>(null);
  const activeSummary = useRef<HTMLButtonElement>(null);
  const [trace, setTrace] = useState<{ key: string; field?: string }>();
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
  const [collapsed, setCollapsed] = useState<number>();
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
    () => (tracingReceipts ? createStoryReceiptTrace(projection) : undefined),
    [projection, tracingReceipts],
  );
  const seenFieldReview = useRef(fieldReviewRequest);
  const [requestedFieldStep, setRequestedFieldStep] = useState<string>();
  const handleFieldReviewRequest = useCallback(
    () => setRequestedFieldStep(undefined),
    [],
  );
  const { scenes, acts } = projection;
  const [showOverview, setOverview] = useState(
    storytelling?.granularity === 'overview',
  );
  const scope =
    !engineering && scenes.length ? (storytelling ?? {}) : undefined;
  const lastSelection = useRef({ activeStep, stepFocusVersion, revealVersion });
  const overview = !!scope && showOverview;
  const lines = scope ? narrativeLines(scenes, scope, acts) : [];
  const following = new Map<number, ReactNode[]>();
  const before: ReactNode[] = [];
  let segment = before;
  let group: string | undefined;
  for (const line of lines) {
    if (line.group && line.group !== group)
      segment.push(
        <h3
          key={`group:${line.key}`}
          className="pt-1 text-sm font-semibold text-primary"
        >
          {line.group}
        </h3>,
      );
    group = line.group;
    if (line.scene) {
      if (line.annotation)
        segment.push(
          <p key={line.key} className="ps-[42px] text-xs text-muted-foreground">
            {line.annotation}
          </p>,
        );
      segment = [];
      following.set(line.scene.stepIndex, segment);
    } else {
      segment.push(
        <div
          key={line.key}
          tabIndex={-1}
          data-story-activity={line.key}
          className="ms-[14px] border-s-2 border-border ps-6 text-sm leading-6 focus-visible:outline-primary"
        >
          {line.text}
          {line.annotation && (
            <p className="text-xs text-muted-foreground">{line.annotation}</p>
          )}
        </div>,
      );
    }
  }
  const [locate, setLocate] = useState<string>();
  useLayoutEffect(() => {
    if (!locate || overview) return;
    const element = Array.from(
      timeline.current?.querySelectorAll<HTMLElement>(
        '[data-story-activity], [data-story-step]',
      ) ?? [],
    ).find(
      (node) =>
        node.dataset.storyActivity === locate ||
        `scene:${node.dataset.storyStep}` === locate,
    );
    element?.scrollIntoView?.({ block: 'nearest' });
    element?.focus({ preventScroll: true });
    setLocate(undefined);
  }, [locate, overview]);
  useLayoutEffect(() => {
    const previous = lastSelection.current;
    lastSelection.current = { activeStep, stepFocusVersion, revealVersion };
    if (
      jumpStep !== undefined ||
      location ||
      fieldReviewRequest ||
      previous.activeStep !== activeStep ||
      previous.stepFocusVersion !== stepFocusVersion ||
      previous.revealVersion !== revealVersion
    )
      setOverview(false);
  }, [
    jumpStep,
    location,
    fieldReviewRequest,
    stepFocusVersion,
    activeStep,
    revealVersion,
  ]);
  const actByStep = new Map(
    acts?.flatMap((act) => act.stepIndexes.map((step) => [step, act] as const)),
  );
  const assumptionsByScene = new Map<StoryScene | undefined, Assumption[]>();
  for (const item of assumptions ?? []) {
    const stepKey = assumptionStepKeys?.get(item.id);
    const target = scenes.find((scene) =>
      stepKey
        ? storyProjectionStepKey(scene) === stepKey
        : item.targetRefs.some(
            ({ storyId, stepId }) =>
              storyId === scene.storyId && (!stepId || stepId === scene.stepId),
          ),
    );
    const items = assumptionsByScene.get(target) ?? [];
    items.push(item);
    assumptionsByScene.set(target, items);
  }
  const pendingStep = scenes.find((scene) =>
    assumptionsByScene
      .get(scene)
      ?.some(({ status }) => status === 'ai_assumed'),
  )?.stepIndex;
  const currentStep =
    jumpStep ?? activeStep ?? pendingStep ?? scenes[0]?.stepIndex;
  const expandedStep =
    jumpStep === undefined && collapsed === currentStep
      ? undefined
      : currentStep;
  const currentScene = scenes.find(
    ({ stepIndex }) => stepIndex === currentStep,
  );
  const currentKey = currentScene && storyProjectionStepKey(currentScene);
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
  ]);
  const stepLabel = (scene: StoryScene) => {
    const act = actByStep.get(scene.stepIndex);
    const prior =
      scene.origin !== 'local' && !projection.journey
        ? projection.prerequisiteFacts?.find(
            ({ storyId, alias }) =>
              storyId === scene.storyId && alias === scene.prerequisiteAlias,
          )
        : undefined;
    const alias =
      !scene.instanceLabel && (act?.alias ?? scene.prerequisiteAlias);
    return [
      act?.storyTitle ?? prior?.title,
      alias,
      `第 ${scene.localStepIndex ?? scene.stepIndex} 步`,
    ]
      .filter(Boolean)
      .join(' · ');
  };
  const followReceipt = (target: string) => {
    if (!currentKey || !receiptLinks?.scene(target)) return;
    if (target === activeReceiptNavigation?.origin) {
      returnToReceipt();
      return;
    }
    const local = scenes.find(
      (scene) => storyProjectionStepKey(scene) === target,
    );
    onInteraction?.();
    if (
      local &&
      target !== currentKey &&
      onActiveStep?.(local.stepIndex) === false
    )
      return;
    setCollapsed(undefined);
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
    onInteraction?.();
    if (origin !== currentKey && onActiveStep?.(original.stepIndex) === false)
      return;
    setCollapsed(undefined);
    setReceiptNavigation(undefined);
    setReceiptTraceKey(origin);
    setReceiptTraceFocus({ key: origin, target: 'toggle' });
  };
  const receiptTrace = (scene: StoryScene) => {
    const key = storyProjectionStepKey(scene);
    return (
      <StoryReceiptTrace
        scene={scene}
        scope={projection.storyTitle}
        structural={projection.source === 'structural'}
        open={receiptTraceKey === key}
        onOpenChange={(open) => {
          onInteraction?.();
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
  const fieldAt = (key: string) =>
    selected?.key === key && selected.nonce === location?.nonce
      ? selected.field
      : location?.stepKey === key && location.flowId === projection.flowId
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
  }, [activeField, currentKey, projection.flowId]);
  useLayoutEffect(() => {
    if (!fieldReviewRequest || seenFieldReview.current === fieldReviewRequest) {
      setRequestedFieldStep((key) => (key === currentKey ? key : undefined));
      return;
    }
    seenFieldReview.current = fieldReviewRequest;
    setRequestedFieldStep(currentKey);
    if (currentKey !== undefined) setCollapsed(undefined);
  }, [currentKey, fieldReviewRequest]);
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
    ).find((element) => element.dataset.storyStepKey === receiptFocus.key);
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
  }, [currentKey, currentStep, engineering, expandedStep, receiptFocus]);
  const scrollToActiveStep = useEffectEvent(() => {
    if (jumpStep === undefined && !location)
      activeSummary.current?.scrollIntoView?.({
        block: 'nearest',
        behavior: 'instant',
      });
  });
  useLayoutEffect(() => {
    setCollapsed(undefined);
  }, [currentStep, jumpStep, stepFocusVersion, revealVersion]);
  useEffect(() => {
    if (activeStep !== undefined) scrollToActiveStep();
  }, [activeStep, stepFocusVersion, revealVersion]);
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
  const cards = (target?: StoryScene) =>
    assumptionsByScene.get(target)?.map((item) => (
      <AssumptionCard
        key={item.id}
        assumption={item}
        disabled={busy}
        changed={diff?.changedAssumptionIds.includes(item.id)}
        onResolve={
          onResolveAssumption &&
          ((action) => onResolveAssumption({ id: item.id, action }))
        }
        onDiscuss={
          onDiscussReview &&
          (() => {
            onInteraction?.();
            onDiscussReview(item, target);
          })
        }
      />
    ));
  return (
    <div ref={timeline} className="grid gap-3" data-story-timeline="">
      {cards()}
      {scope && (
        <StoryRetelling
          scope={scope}
          flowId={projection.flowId}
          preview={projection.source === 'structural'}
          review={retellingReview}
          lines={lines}
          overview={overview}
          onOverview={setOverview}
          onInteraction={onInteraction}
          onCorrect={onCorrect}
          onLocate={(line) => {
            setOverview(false);
            if (line.scene) {
              setCollapsed(undefined);
              onActiveStep?.(line.scene.stepIndex);
            }
            setLocate(line.scene ? `scene:${line.scene.stepIndex}` : line.key);
          }}
        />
      )}
      {!overview && before}
      {!overview &&
        scenes.map((scene, index) => {
          const key = storyProjectionStepKey(scene);
          const sceneKey = JSON.stringify([projection.flowId, key]);
          const frontier = projection.prefixProgress?.frontierStepSequence;
          const act = actByStep.get(scene.stepIndex);
          const previousAct = actByStep.get(scenes[index - 1]?.stepIndex);
          const blockingDiagnostics = renderDiagnostics?.(scene, true);
          const modelingGaps =
            scene.gapSlots?.filter(
              ({ category, kind }) =>
                category === 'modeling' &&
                !(kind === 'unresolvable_derivation' && blockingDiagnostics),
            ) ?? [];
          const open = expandedStep === scene.stepIndex;
          const preview = open && !engineering ? previewReceipt : undefined;
          const id = `${contentId}-${scene.stepIndex}`;
          const selectedField = fieldAt(key);
          const {
            instanceIdentifier,
            referenceCode,
            businessReferenceCode,
            businessChanges,
          } = scene.documentCard;
          const engineeringIdentifier =
            instanceIdentifier ??
            (referenceCode !== businessReferenceCode
              ? referenceCode
              : undefined);
          const { entityId } = scene.activity.workObject;
          const stepRef = scene.stepRef;
          const viewConcept =
            onViewConcept && stepRef
              ? (field?: string) =>
                  onViewConcept(entityId, field, {
                    flowId: projection.flowId,
                    stepKey: stepRef,
                  })
              : undefined;
          const canViewField = (field: string) =>
            hasConceptField?.(entityId, field) === true;
          const selectedConceptField =
            !engineering &&
            viewConcept &&
            selectedField &&
            canViewField(selectedField)
              ? (scene.documentCard.submittedFields.find(
                  ({ name }) => name === selectedField,
                ) ??
                scene.documentCard.systemFields.find(
                  ({ name }) => name === selectedField,
                ))
              : undefined;
          const selectReceiptField = (field: string, receipt = scene) => {
            onInteraction?.();
            const receiptKey = storyProjectionStepKey(receipt);
            setSelected({ key: receiptKey, field, nonce: location?.nonce });
            if (
              receipt.documentCard.systemFields.some(
                ({ name }) => name === field,
              )
            )
              onSystemFieldsChange({
                sceneKey: JSON.stringify([projection.flowId, receiptKey]),
                open: true,
              });
          };
          const traceSourceAction = (hop: StoryFieldHop) => {
            const source = receiptForHop(hop);
            if (!source || (source !== scene && !onActiveStep)) return;
            return () => {
              if (
                source !== scene &&
                onActiveStep?.(source.stepIndex) === false
              )
                return false;
              setCollapsed(undefined);
              selectReceiptField(hop.fieldName, source);
              setReceiptFocus({
                key: storyProjectionStepKey(source),
                field: hop.fieldName,
                reveal: true,
              });
              return true;
            };
          };
          const engineeringTrace =
            open && trace?.key === key ? trace : undefined;
          const selectField = (field: string) => {
            onInteraction?.();
            setSelected({
              key,
              field: selectedField === field ? undefined : field,
              nonce: location?.nonce,
            });
          };
          const engineeringNavigation: StoryEngineeringNavigation = {
            visible: !!engineering,
            selectedField,
            trace: engineeringTrace,
            onSelectField: selectField,
            onBackToReceipt:
              onOpenBusiness &&
              ((field) => {
                if (field) selectReceiptField(field);
                else onInteraction?.();
                onOpenBusiness();
              }),
            onComment: onComment && ((field) => onComment(scene, field)),
            onDispute: onDispute && ((field) => onDispute(scene, field)),
            onViewConcept: viewConcept,
          };
          const needsDecision = assumptionsByScene
            .get(scene)
            ?.some(({ status }) => status === 'ai_assumed');
          const actions = open && (
            <div
              className="flex min-w-0 flex-wrap items-center gap-1 [&>button]:touch-target"
              onFocusCapture={onInteraction}
            >
              {viewConcept && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  aria-label={`查词典 · ${selectedConceptField?.label ?? scene.documentCard.title}`}
                  onClick={() => viewConcept(selectedConceptField?.name)}
                >
                  <BookOpen aria-hidden="true" data-icon="inline-start" />
                  查词典
                </Button>
              )}
              <StoryFieldReview
                scene={scene}
                engineering={!!engineering}
                selectedField={activeField}
                onViewConcept={viewConcept}
                hasConceptField={canViewField}
                glossaryOpen={glossaryOpen}
                openRequested={requestedFieldStep === key}
                onRequestHandled={handleFieldReviewRequest}
                onViewSource={
                  !engineering || onOpenBusiness
                    ? (field) => {
                        onVisitField?.(field);
                        selectReceiptField(field);
                        setReceiptFocus({ key, field });
                        if (engineering) onOpenBusiness?.();
                      }
                    : undefined
                }
                onTrace={
                  onOpenEngineering &&
                  ((field) => {
                    onVisitField?.(field);
                    onInteraction?.();
                    setSelected({ key, field, nonce: location?.nonce });
                    setTrace({ key, field });
                    onOpenEngineering();
                  })
                }
                onComment={
                  onComment &&
                  ((name, immediate) => onComment(scene, name, immediate))
                }
                onQuestion={onQuestion && ((name) => onQuestion(scene, name))}
                onDispute={onDispute && ((name) => onDispute(scene, name))}
              />
              {onComment && (
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label="添加修改意见"
                  onClick={() => onComment(scene)}
                >
                  <MessageSquare aria-hidden="true" className="size-3.5" />{' '}
                  修改意见
                </Button>
              )}
              {renderDiagnostics?.(scene, false)}
            </div>
          );
          return (
            <Fragment key={key}>
              {act && act !== previousAct && (
                <h3 className="flex flex-wrap items-center justify-between gap-1 pt-2 text-sm font-semibold">
                  {act.storyTitle}
                  {act.alias && (engineering || !act.instanceLabel)
                    ? ` [${act.alias}]`
                    : ''}
                  {act.instanceLabel ? ` · ${act.instanceLabel}` : ''}
                </h3>
              )}
              <div
                className={cn(
                  'relative ps-[42px]',
                  index < scenes.length - 1 &&
                    "before:absolute before:start-[14px] before:top-[30px] before:h-[calc(100%+12px)] before:border-s before:border-border before:content-['']",
                )}
              >
                <span
                  aria-hidden="true"
                  data-story-step-index=""
                  className={cn(
                    'absolute start-0 top-[15px] grid size-[29px] place-items-center rounded-full border border-border bg-surface font-mono text-[11px] font-semibold tabular-nums text-muted-foreground ring-4 ring-background',
                    currentStep === scene.stepIndex &&
                      'border-primary bg-primary text-primary-foreground ring-accent',
                  )}
                >
                  {String(index + 1).padStart(2, '0')}
                </span>
                <Card
                  asChild
                  elevation="story"
                  className="scroll-mt-3 overflow-clip has-[[data-story-step-toggle]:focus-visible]:outline-2 has-[[data-story-step-toggle]:focus-visible]:outline-primary aria-[current=step]:border-primary/65 aria-[current=step]:ring-2 aria-[current=step]:ring-accent"
                >
                  <section
                    data-story-step={scene.stepIndex}
                    data-story-step-key={key}
                    tabIndex={-1}
                    aria-current={
                      currentStep === scene.stepIndex ? 'step' : undefined
                    }
                  >
                    <PictogramSentenceRow
                      scene={scene}
                      open={open}
                      contentId={id}
                      needsDecision={needsDecision}
                      blockLabel={
                        stepBlockLabel?.(scene.stepIndex) ??
                        (blockingDiagnostics ? '交付阻断' : undefined)
                      }
                      changed={
                        diff?.addedStepKeys.has(key) ||
                        diff?.modifiedSteps.has(key)
                      }
                      disputeCount={disputeCounts?.get(scene.stepIndex)?.length}
                      onRename={onRename}
                      editActivity={projection.source === 'authored'}
                      engineering={engineering}
                      buttonRef={
                        activeStep === scene.stepIndex
                          ? activeSummary
                          : undefined
                      }
                      onToggle={() => {
                        onInteraction?.();
                        setReceiptNavigation(undefined);
                        setReceiptTraceKey(undefined);
                        setCollapsed(open ? scene.stepIndex : undefined);
                        if (!open && activeStep !== scene.stepIndex)
                          onActiveStep?.(scene.stepIndex);
                      }}
                    />
                    <DisclosureContent id={id} open={open} unmount>
                      {preview ? (
                        <div
                          className="grid gap-2 px-[18px] pb-4"
                          data-story-receipt-trace-preview=""
                        >
                          <p className="text-xs font-medium text-muted-foreground">
                            关联步骤 · {stepLabel(preview)}
                          </p>
                          <StorySceneSheet
                            scene={preview}
                            compact
                            receiptTrace={receiptTrace(preview)}
                          />
                        </div>
                      ) : (
                        <>
                          <div className="space-y-2 px-[18px] pb-4">
                            {blockingDiagnostics}
                            {cards(scene)}
                            {renderDisputes?.(scene)}
                            {frontier !== undefined &&
                              scene.acceptanceStatus === 'waiting_upstream' &&
                              !scene.gapSlots?.length &&
                              !blockingDiagnostics && (
                                <p className="text-muted-foreground">
                                  本步已就绪，等待前序第 {frontier}{' '}
                                  步补齐后即可一并交付。
                                </p>
                              )}
                            {modelingGaps.length > 0 && (
                              <div
                                role="group"
                                aria-label="模型规范缺口"
                                className="grid gap-2"
                              >
                                {modelingGaps.map((slot) => (
                                  <Button
                                    key={slot.slotId}
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    className="h-auto justify-start whitespace-normal text-start"
                                    disabled={!onGapSlot}
                                    onClick={() => onGapSlot?.(slot)}
                                  >
                                    {slot.label} · 澄清
                                  </Button>
                                ))}
                              </div>
                            )}
                            <StoryLensSlot
                              engineering={!!engineering}
                              selectedField={selectedField}
                              trace={engineeringTrace}
                              onTraceComplete={() => setTrace(undefined)}
                              business={
                                <StorySceneSheet
                                  scene={scene}
                                  compact
                                  receiptTrace={receiptTrace(scene)}
                                  sharedModelingGaps
                                  diff={diff?.modifiedSteps.get(key)}
                                  added={diff?.addedStepKeys.has(key)}
                                  selectedField={selectedField}
                                  onSelectField={selectField}
                                  onSelectTraceField={
                                    engineering ? undefined : selectReceiptField
                                  }
                                  onTraceHop={onTraceHop}
                                  traceSourceAction={traceSourceAction}
                                  onTraceQuestion={
                                    onQuestion &&
                                    ((field, hop) => {
                                      const source = receiptForHop(hop);
                                      onInteraction?.();
                                      if (source && hop)
                                        onQuestion(source, hop.fieldName);
                                      else onQuestion(scene, field);
                                    })
                                  }
                                  onTraceReview={
                                    onDispute &&
                                    (() => {
                                      onInteraction?.();
                                      setRequestedFieldStep(key);
                                    })
                                  }
                                  onViewConcept={
                                    viewConcept && (() => viewConcept())
                                  }
                                  onTrace={
                                    onOpenEngineering &&
                                    (() => {
                                      onInteraction?.();
                                      setTrace({ key, field: selectedField });
                                      onOpenEngineering();
                                    })
                                  }
                                  onGapSlot={onGapSlot}
                                  exampleGapRange={exampleGapRange}
                                  systemFieldsExpanded={
                                    (selectedField === revealField &&
                                      scene.documentCard.systemFields.some(
                                        ({ name }) => name === revealField,
                                      )) ||
                                    (systemFields?.get(sceneKey) ??
                                      !!diff?.modifiedSteps.get(key))
                                  }
                                  onSystemFieldsExpandedChange={(open) =>
                                    onSystemFieldsChange({ sceneKey, open })
                                  }
                                />
                              }
                              contract={
                                open && (
                                  <>
                                    {renderEngineering?.(
                                      scene,
                                      engineeringNavigation,
                                    ) ?? (
                                      <StepEngineeringXRay
                                        scene={scene}
                                        inLens
                                        {...engineeringNavigation}
                                      />
                                    )}
                                    {engineering && engineeringIdentifier && (
                                      <p className="shrink-0 px-1 text-xs wrap-anywhere text-muted-foreground">
                                        凭证实例 ·{' '}
                                        <code>{engineeringIdentifier}</code>
                                      </p>
                                    )}
                                    {engineering &&
                                      !!businessChanges?.length && (
                                        <BusinessChangesTable
                                          changes={businessChanges}
                                          engineering
                                        />
                                      )}
                                  </>
                                )
                              }
                            />
                          </div>
                          {open &&
                            (renderWhatIf?.(scene, actions) || (
                              <footer className="flex min-h-[41px] items-center border-t border-border px-3">
                                {actions}
                              </footer>
                            ))}
                        </>
                      )}
                    </DisclosureContent>
                  </section>
                </Card>
              </div>
              {following.get(scene.stepIndex)}
            </Fragment>
          );
        })}
      {!!diff?.removedScenes.length && (
        <ul
          aria-label="本轮删除的步骤"
          className="space-y-1 rounded border border-destructive-border bg-destructive-subtle p-2"
        >
          {diff.removedScenes.map((scene) => (
            <li key={storyProjectionStepKey(scene)}>
              <span className="text-destructive">已删除 · </span>
              <del>{storyStepHeading(scene, engineering)}</del>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
