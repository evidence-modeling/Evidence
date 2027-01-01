import type {
  StoryLocation,
  ViewStoryConcept,
} from '../../model/storyLocation';
import { storyStepHeading } from '../../model/storyPresentation';
import type { RenameSemanticTerm } from './SemanticTermChip';
import {
  Fragment,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useId,
  useRef,
  type RefObject,
  type ReactNode,
} from 'react';
import {
  storyProjectionStepKey,
  projectStoryReading,
  type StoryReadingSource,
  type StoryReadingLine,
  type StoryProjection,
  type FlowGapSlot,
  type StoryProjectionDiff,
  type StoryScene,
} from '@evidence/model-core';
import type { Assumption } from '@evidence/schema';
import { NarrativeRow, SceneHeading } from './NarrativeRow';
import { useStoryReading } from './useStoryReading';
import { AssumptionCard, type LocalAssumptionAction } from './AssumptionCard';
import type { ObserveStoryTraceHop } from './StoryAmountTrace';
import {
  StoryOperationCard,
  type OperationDetails,
} from './StoryOperationCard';
import { StoryTimeline } from './StoryDrawerFrame';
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

export interface StorySentenceFocus {
  flowId: string;
  stepRef?: string;
  text: string;
}
export interface StoryReadingHost extends StoryReadingSource {
  id: string;
  simulated: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  scroller: RefObject<HTMLDivElement | null>;
  lineRef: RefObject<HTMLButtonElement | null>;
  count: number;
  verify: ReactNode;
  acceptance: ReactNode;
  analysis: ReactNode;
  verification: ReactNode;
  current?: StoryReadingLine;
  focusedKey?: string;
  selectedField?: string;
  focusVersion?: object | null;
  select: (key: string, field?: string) => boolean;
  choose: (line: StoryReadingLine) => void;
  closePanel: () => void;
  actions: (line: StoryReadingLine) => ReactNode;
  details: (
    line: StoryReadingLine,
    open: boolean,
    scene?: StoryScene,
  ) => OperationDetails;
}

export function StoryScriptView({
  authored,
  projection,
  sourceStepRefs,
  onSentenceFocus,
  activeStep,
  stepFocusVersion,
  jumpStep,
  location,
  onOpenEngineering,
  onOpenBusiness,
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
  assumptions = projection?.assumptions,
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
  projection?: StoryProjection;
  authored?: StoryReadingHost;
  sourceStepRefs?: ReadonlySet<string>;
  onSentenceFocus?: (focus?: StorySentenceFocus) => void;
  activeStep?: number;
  stepFocusVersion?: number;
  jumpStep?: number;
  location?: StoryLocation & { nonce: number };
  onOpenEngineering?: () => void;
  onOpenBusiness?: () => void;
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
  const flowId = authored?.id ?? projection!.flowId;
  const acts = projection?.acts;
  const items = projectStoryReading(projection, authored, sourceStepRefs);
  const scenes = items.flatMap((item) =>
    item.kind === 'operation' && item.scene ? [item.scene] : [],
  );
  const selectStep = (sequence: number) => {
    if (!authored) return onActiveStep?.(sequence);
    const row = items.find(
      (item) => item.kind === 'operation' && item.scene?.stepIndex === sequence,
    );
    return !!row && authored.select(row.key);
  };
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
  const {
    selected,
    opened,
    focused,
    activate,
    navigate,
    expandStep,
    clearActivity,
  } = useStoryReading(
    items,
    authored,
    jumpStep ?? activeStep ?? pendingStep ?? scenes[0]?.stepIndex,
    onActiveStep,
    stepFocusVersion,
    location?.nonce,
    fieldReviewRequest,
  );
  const currentScene = selected?.scene;
  const currentStep = currentScene?.stepIndex;
  const currentKey = currentScene && storyProjectionStepKey(currentScene);
  const expandedStep = opened?.scene?.stepIndex;
  const stepRef = focused?.anchor
    ? storyProjectionStepKey(focused.anchor)
    : currentKey;
  const text = focused?.text ?? currentScene?.narrative.prose;
  useLayoutEffect(() => {
    if (!onSentenceFocus || !stepRef || !text) return;
    onSentenceFocus({ flowId, stepRef, text });
    return () => onSentenceFocus(undefined);
  }, [onSentenceFocus, flowId, stepRef, text]);
  const stepLabel = (scene: StoryScene) => {
    const act = actByStep.get(scene.stepIndex);
    const prior =
      scene.origin !== 'local' && !projection?.composed
        ? projection?.prerequisiteFacts?.find(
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
  const { sceneTracing, selectReceiptField } = useStoryScriptFieldTracing({
    flowId,
    timeline,
    currentScene,
    currentKey,
    currentStep,
    expandedStep,
    engineering,
    location,
    fieldReviewRequest,
    onActiveFieldChange,
    controlled: authored && {
      field: authored.selectedField,
      stepKey: selected?.key,
      select: (key, field) => {
        const row = items.find(
          (item) =>
            item.kind === 'operation' &&
            item.scene &&
            storyProjectionStepKey(item.scene) === key,
        );
        return !!row && authored.select(row.key, field);
      },
    },
    onVisitField,
    onOpenEngineering,
    onOpenBusiness,
    expandStep,
    onSystemFieldsChange,
  });
  const scrollToActiveStep = useEffectEvent(() => {
    if (!authored && jumpStep === undefined && !location)
      activeSummary.current?.scrollIntoView?.({
        block: 'nearest',
        behavior: 'instant',
      });
  });
  useEffect(() => {
    if (activeStep !== undefined) scrollToActiveStep();
  }, [activeStep, stepFocusVersion]);
  const receiptNavigation = useStoryScriptReceiptNavigation({
    projection,
    scenes,
    sourceStepRefs,
    timeline,
    currentScene,
    expandedStep,
    engineering,
    selectedField:
      currentScene && sceneTracing(currentScene, true).selectedField,
    revision: reviewRevision,
    locationNonce: location?.nonce,
    fieldReviewRequest,
    stepLabel,
    canSelectStep: !!(authored || onActiveStep),
    selectReceipt: (scene, field) => {
      if (
        !authored &&
        storyProjectionStepKey(scene) !== currentKey &&
        selectStep(scene.stepIndex) === false
      )
        return false;
      return selectReceiptField(scene, field);
    },
    expandStep,
  });
  const cards = (target?: StoryScene) =>
    assumptionsByScene
      .get(target)
      ?.map((item) => (
        <AssumptionCard
          key={JSON.stringify([
            item.id,
            flowId,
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
            ((choice) => onAdoptAssumption(item, choice, target))
          }
          onDefer={onDeferAssumption && (() => onDeferAssumption(item))}
          onDiscuss={onDiscussReview && (() => onDiscussReview(item, target))}
        />
      ));
  return (
    <StoryTimeline
      ref={timeline}
      onFocusCapture={(event) => {
        if (!event.target.hasAttribute('data-story-activity')) clearActivity();
      }}
      onKeyDown={(event) =>
        navigate(event, receiptNavigation.resetReceiptNavigation)
      }
    >
      {cards()}
      {items.map((item, index) => {
        const { key } = item;
        if (item.kind === 'section')
          return (
            <SceneHeading item={item} key={key} engineering={engineering} />
          );
        const current =
          item.kind === 'narrative' ? item === focused : item === selected;
        const summaryRef = current
          ? (authored?.lineRef ?? activeSummary)
          : undefined;
        const toggle = () =>
          activate(item, true, receiptNavigation.resetReceiptNavigation);
        if (item.kind === 'narrative')
          return (
            <NarrativeRow
              key={key}
              item={item}
              current={current}
              buttonRef={summaryRef}
              onSelect={toggle}
              actions={
                current &&
                item.line &&
                !item.line.draft &&
                authored?.actions(item.line)
              }
            />
          );
        const { scene, reviewable } = item;
        const open = item === opened;
        const operation =
          item.line && authored?.details(item.line, open, scene);
        const needsDecision =
          scene &&
          assumptionsByScene
            .get(scene)
            ?.some(({ status }) => status === 'ai_assumed');
        return (
          <Fragment key={key}>
            {item.annotation && (
              <p className="ps-[42px] text-xs text-muted-foreground">
                {item.annotation}
              </p>
            )}
            <StoryOperationCard
              item={item}
              operation={operation}
              last={items[index + 1]?.kind !== 'operation'}
              id={`${contentId}-${item.sequence}`}
              flowId={flowId}
              source={projection?.source ?? 'authored'}
              frontier={projection?.prefixProgress?.frontierStepSequence}
              current={current}
              open={open}
              summaryRef={summaryRef}
              onToggle={toggle}
              tracing={scene && sceneTracing(scene, open)}
              preview={
                open && !engineering ? receiptNavigation.preview : undefined
              }
              stepLabel={stepLabel}
              receiptNavigation={receiptNavigation}
              assumptionCards={scene && cards(scene)}
              needsDecision={needsDecision}
              disputeCount={
                scene && disputeCounts?.get(scene.stepIndex)?.length
              }
              diff={diff}
              revealField={revealField}
              onOpenBusiness={onOpenBusiness}
              onViewConcept={onViewConcept}
              hasConceptField={hasConceptField}
              glossaryOpen={glossaryOpen}
              onTraceHop={onTraceHop}
              onComment={
                reviewable &&
                (!authored || projection?.composed || scene?.origin === 'local')
                  ? onComment
                  : undefined
              }
              onQuestion={reviewable ? onQuestion : undefined}
              onDispute={reviewable ? onDispute : undefined}
              onRename={
                reviewable && (!operation || open) ? onRename : undefined
              }
              engineering={engineering}
              renderEngineering={renderEngineering}
              stepBlockLabel={stepBlockLabel}
              renderDiagnostics={authored ? undefined : renderDiagnostics}
              renderDisputes={reviewable ? renderDisputes : undefined}
              renderWhatIf={authored ? undefined : renderWhatIf}
              onGapSlot={onGapSlot}
              exampleGapRange={exampleGapRange}
              systemFields={systemFields}
              onSystemFieldsChange={onSystemFieldsChange}
            />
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
    </StoryTimeline>
  );
}
