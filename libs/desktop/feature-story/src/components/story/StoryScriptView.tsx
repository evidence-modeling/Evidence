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
  type KeyboardEvent,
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
import { narrativeLines, type StorySentenceFocus } from './storySentences';
import { AssumptionCard, type LocalAssumptionAction } from './AssumptionCard';
import type { ObserveStoryTraceHop } from './StoryAmountTrace';
import { ProjectedSceneCard } from './StoryScriptSceneCard';
import { StoryTimeline } from './StoryDrawerFrame';
import { useStoryScriptFieldTracing } from './useStoryScriptFieldTracing';
import { useStoryScriptReceiptNavigation } from './useStoryScriptReceiptNavigation';

const sentenceButtons = '[data-story-step-toggle], [data-story-activity]';

function adjacentSentence(event: KeyboardEvent<HTMLDivElement>) {
  const { key, target } = event;
  if (
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.nativeEvent.isComposing ||
    !(target instanceof HTMLElement) ||
    (key !== 'ArrowDown' &&
      key !== 'ArrowUp' &&
      key !== 'Home' &&
      key !== 'End')
  )
    return;
  // A review jump may focus the card itself, never intercept its field controls.
  const current = target.hasAttribute('data-story-step')
    ? target.querySelector('[data-story-step-toggle]')
    : target;
  if (!current?.matches(sentenceButtons)) return;
  const buttons =
    event.currentTarget.querySelectorAll<HTMLButtonElement>(sentenceButtons);
  const index = Array.prototype.indexOf.call(buttons, current);
  if (index < 0) return;
  if (key === 'Home') return buttons[0];
  if (key === 'End') return buttons[buttons.length - 1];
  return buttons[index + (key === 'ArrowDown' ? 1 : -1)];
}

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
  const [collapsed, setCollapsed] = useState<number>();
  const expandStep = useCallback(() => setCollapsed(undefined), []);
  const { scenes, acts } = projection;
  const [activity, setActivity] = useState<string>();
  const lines =
    !sourceStepRefs && (storytelling || acts?.some((act) => act.storytelling))
      ? narrativeLines(scenes, storytelling ?? {}, acts)
      : [];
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
        <button
          key={line.key}
          type="button"
          data-story-activity={line.key}
          aria-current={activity === line.key ? 'true' : undefined}
          className="ms-[14px] rounded-sm py-1 ps-7 text-start text-sm leading-6 wrap-anywhere hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary active:bg-accent aria-[current=true]:bg-accent"
          onClick={() => setActivity(line.key)}
        >
          {line.text}
          {line.annotation && (
            <span className="block text-xs text-muted-foreground">
              {line.annotation}
            </span>
          )}
        </button>,
      );
    }
  }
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
  const prose = activity && lines.find((line) => line.key === activity);
  const sentence =
    currentKey && (!sourceStepRefs || sourceStepRefs.has(currentKey))
      ? currentScene?.narrative.prose
      : undefined;
  const stepRef =
    prose && prose.anchorScene
      ? storyProjectionStepKey(prose.anchorScene)
      : currentKey;
  const text = prose ? prose.text : sentence;
  useLayoutEffect(() => {
    setActivity(undefined);
  }, [currentKey, stepFocusVersion, fieldReviewRequest, location?.nonce]);
  useLayoutEffect(() => {
    if (!onSentenceFocus || !stepRef || !text) return;
    onSentenceFocus({ flowId: projection.flowId, stepRef, text });
    return () => onSentenceFocus(undefined);
  }, [onSentenceFocus, projection.flowId, stepRef, text]);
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
  }, [currentStep, jumpStep, stepFocusVersion]);
  useEffect(() => {
    if (activeStep !== undefined) scrollToActiveStep();
  }, [activeStep, stepFocusVersion]);
  const cards = (target?: StoryScene) =>
    assumptionsByScene
      .get(target)
      ?.map((item) => (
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
        if (activity && !event.target.hasAttribute('data-story-activity'))
          setActivity(undefined);
      }}
      onKeyDown={(event) => {
        const next = adjacentSentence(event);
        if (!next || next === event.target) return;
        const activityKey = next.dataset.storyActivity;
        if (activityKey) setActivity(activityKey);
        else {
          const step = Number(
            next.closest<HTMLElement>('[data-story-step]')?.dataset.storyStep,
          );
          if (step !== currentStep && onActiveStep?.(step) === false) return;
          resetReceiptNavigation();
          expandStep();
          setActivity(undefined);
        }
        event.preventDefault();
        next.focus();
      }}
    >
      {projection.provenance === 'simulation' && (
        <p className="text-sm text-muted-foreground">
          本故事包含模拟样例，不代表实际业务记录。
        </p>
      )}
      {cards()}
      {before}
      {scenes.map((scene, index) => {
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
              <h3 className="truncate pt-2 text-sm font-semibold">
                {act.storyTitle}
                {act.alias && (engineering || !act.instanceLabel)
                  ? ` [${act.alias}]`
                  : ''}
                {act.instanceLabel ? ` · ${act.instanceLabel}` : ''}
              </h3>
            )}
            <ProjectedSceneCard
              scene={scene}
              index={index}
              last={
                index === scenes.length - 1 ||
                actByStep.get(scenes[index + 1]?.stepIndex) !== act ||
                !!following.get(scene.stepIndex)?.length
              }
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
                if (
                  !open &&
                  activeStep !== scene.stepIndex &&
                  onActiveStep?.(scene.stepIndex) === false
                )
                  return;
                setActivity(undefined);
                resetReceiptNavigation();
                setCollapsed(open ? scene.stepIndex : undefined);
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
    </StoryTimeline>
  );
}
