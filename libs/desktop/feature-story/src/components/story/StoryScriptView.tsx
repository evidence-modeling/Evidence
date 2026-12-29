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
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  storyProjectionStepKey,
  type BusinessStoryProjection,
  type FlowGapSlot,
  type StoryProjectionDiff,
  type StoryScene,
} from '@evidence/model-core';
import type { Assumption, Storytelling } from '@evidence/schema';
import {
  StoryRetelling,
  narrativeLines,
  type Correction,
  type RetellingReview,
  type StorySentenceFocus,
} from './StoryRetelling';
import { AssumptionCard, type LocalAssumptionAction } from './AssumptionCard';
import type { ObserveStoryTraceHop } from './StoryAmountTrace';
import { StoryScriptSceneCard } from './StoryScriptSceneCard';
import { useStoryScriptFieldTracing } from './useStoryScriptFieldTracing';
import { useStoryScriptReceiptNavigation } from './useStoryScriptReceiptNavigation';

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
  sourceStepRefs,
  onCorrect,
  retellingReview,
  storyMenuItems,
  onSentenceFocus,
  detailsVisible,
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
  onAdoptAssumption,
  onDeferAssumption,
  applyingAssumption,
  reviewRevision,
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
  sourceStepRefs?: ReadonlySet<string>;
  onCorrect?: (value: Correction) => Promise<boolean>;
  retellingReview?: RetellingReview;
  storyMenuItems?: ReactNode;
  onSentenceFocus?: (focus?: StorySentenceFocus) => void;
  /** Explicit technical detail mode; persisted storytelling granularity is not a user choice. */
  detailsVisible?: boolean;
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
    action: LocalAssumptionAction;
  }) => Promise<boolean> | void;
  onDiscussReview?: (item: Assumption, scene?: StoryScene) => void;
  onAdoptAssumption?: (
    item: Assumption,
    choice: string,
    scene?: StoryScene,
  ) => Promise<boolean>;
  onDeferAssumption?: (item: Assumption) => void;
  applyingAssumption?: string;
  reviewRevision?: number;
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
  const [collapsed, setCollapsed] = useState<number>();
  const expandStep = useCallback(() => setCollapsed(undefined), []);
  const { scenes, acts } = projection;
  const locationNonce = location?.nonce;
  const [showOverview, setOverview] = useState(
    !engineering &&
      !detailsVisible &&
      jumpStep === undefined &&
      locationNonce === undefined,
  );
  const [previousRequest, setPreviousRequest] = useState({
    jumpStep,
    locationNonce,
    fieldReviewRequest,
    revealVersion,
  });
  if (
    previousRequest.jumpStep !== jumpStep ||
    previousRequest.locationNonce !== locationNonce ||
    previousRequest.fieldReviewRequest !== fieldReviewRequest ||
    previousRequest.revealVersion !== revealVersion
  ) {
    setPreviousRequest({
      jumpStep,
      locationNonce,
      fieldReviewRequest,
      revealVersion,
    });
    // Render the detail targets before the drawer's location layout effect runs.
    // A request that remains in props must not undo returning to the prose.
    if (
      (jumpStep !== undefined && jumpStep !== previousRequest.jumpStep) ||
      (locationNonce !== undefined &&
        locationNonce !== previousRequest.locationNonce) ||
      (fieldReviewRequest &&
        fieldReviewRequest !== previousRequest.fieldReviewRequest) ||
      revealVersion !== previousRequest.revealVersion
    )
      setOverview(false);
  }
  const scope =
    !engineering && scenes.length ? (storytelling ?? {}) : undefined;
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
  const { previewReceipt, receiptTrace, resetReceiptNavigation } =
    useStoryScriptReceiptNavigation({
      projection,
      timeline,
      currentKey,
      expandedStep,
      engineering,
      stepLabel,
      onActiveStep,
      onInteraction,
      expandStep,
    });
  const sceneTracing = useStoryScriptFieldTracing({
    flowId: projection.flowId,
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
    onInteraction,
    onOpenEngineering,
    onOpenBusiness,
    expandStep,
    onSystemFieldsChange,
  });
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
  const cards = (target?: StoryScene) =>
    assumptionsByScene.get(target)?.map((item) => (
      <AssumptionCard
        key={JSON.stringify([
          item.id,
          projection.flowId,
          target && storyProjectionStepKey(target),
          reviewRevision,
        ])}
        assumption={item}
        disabled={busy}
        applying={applyingAssumption === item.id}
        changed={diff?.changedAssumptionIds.includes(item.id)}
        onResolve={
          onResolveAssumption &&
          ((action) => onResolveAssumption({ id: item.id, action }))
        }
        onAdopt={
          onAdoptAssumption &&
          ((choice) => {
            onInteraction?.();
            return onAdoptAssumption(item, choice, target);
          })
        }
        onDefer={
          onDeferAssumption &&
          (() => {
            onInteraction?.();
            onDeferAssumption(item);
          })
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
      {projection.provenance === 'simulation' && (
        <p className="text-sm text-muted-foreground">
          本故事包含模拟样例，不代表实际业务记录。
        </p>
      )}
      {cards()}
      {scope && !sourceStepRefs && (
        <StoryRetelling
          scope={scope}
          flowId={projection.flowId}
          preview={projection.source === 'structural'}
          review={retellingReview}
          storyMenuItems={storyMenuItems}
          onSentenceFocus={onSentenceFocus}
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
      {!overview && !sourceStepRefs && before}
      {(sourceStepRefs || !overview) &&
        scenes.map((scene, index) => {
          const key = storyProjectionStepKey(scene);
          if (sourceStepRefs && !sourceStepRefs.has(key)) return null;
          const act = actByStep.get(scene.stepIndex);
          const previousAct = actByStep.get(scenes[index - 1]?.stepIndex);
          const open = expandedStep === scene.stepIndex;
          const needsDecision = assumptionsByScene
            .get(scene)
            ?.some(({ status }) => status === 'ai_assumed');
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
              <StoryScriptSceneCard
                scene={scene}
                index={index}
                last={index === scenes.length - 1}
                id={`${contentId}-${scene.stepIndex}`}
                flowId={projection.flowId}
                source={projection.source}
                frontier={projection.prefixProgress?.frontierStepSequence}
                current={currentStep === scene.stepIndex}
                open={open}
                summaryRef={
                  activeStep === scene.stepIndex ? activeSummary : undefined
                }
                onToggle={() => {
                  onInteraction?.();
                  resetReceiptNavigation();
                  setCollapsed(open ? scene.stepIndex : undefined);
                  if (!open && activeStep !== scene.stepIndex)
                    onActiveStep?.(scene.stepIndex);
                }}
                tracing={sceneTracing(scene, open)}
                preview={open && !engineering ? previewReceipt : undefined}
                stepLabel={stepLabel}
                receiptTrace={receiptTrace}
                assumptionCards={cards(scene)}
                needsDecision={needsDecision}
                disputeCount={disputeCounts?.get(scene.stepIndex)?.length}
                diff={diff}
                revealField={revealField}
                onInteraction={onInteraction}
                onOpenBusiness={onOpenBusiness}
                onViewConcept={onViewConcept}
                hasConceptField={hasConceptField}
                glossaryOpen={glossaryOpen}
                onTraceHop={onTraceHop}
                onComment={onComment}
                onQuestion={onQuestion}
                onDispute={onDispute}
                onRename={onRename}
                engineering={engineering}
                renderEngineering={renderEngineering}
                stepBlockLabel={stepBlockLabel}
                renderDiagnostics={renderDiagnostics}
                renderDisputes={renderDisputes}
                renderWhatIf={renderWhatIf}
                onGapSlot={onGapSlot}
                exampleGapRange={exampleGapRange}
                systemFields={systemFields}
                onSystemFieldsChange={onSystemFieldsChange}
              />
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
