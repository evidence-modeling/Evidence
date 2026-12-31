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
  type RefObject,
  type ComponentProps,
  type ReactNode,
} from 'react';
import {
  storyProjectionStepKey,
  type StoryProjection,
  type FlowGapSlot,
  type StoryProjectionDiff,
  type StoryScene,
} from '@evidence/model-core';
import type { Assumption, Storytelling } from '@evidence/schema';
import { narrativeLines, type StorySentenceFocus } from './storySentences';
import { AssumptionCard, type LocalAssumptionAction } from './AssumptionCard';
import type { ObserveStoryTraceHop } from './StoryAmountTrace';
import { ProjectedSceneCard } from './StoryScriptSceneCard';
import { StoryOperationCard } from './StoryOperationCard';
import { StoryTimeline } from './StoryDrawerFrame';
import { useStoryScriptFieldTracing } from './useStoryScriptFieldTracing';
import { useStoryScriptReceiptNavigation } from './useStoryScriptReceiptNavigation';

const sentenceButtons = '[data-story-step-toggle], button[data-story-activity]';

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

export interface AuthoredTimeline {
  id: string;
  title: string;
  simulated: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  scroller: RefObject<HTMLDivElement | null>;
  count: number;
  verify: ReactNode;
  acceptance: ReactNode;
  analysis: ReactNode;
  verification: ReactNode;
  executionRefs: ReadonlyMap<string, string>;
  rows: {
    key: string;
    heading?: ReactNode;
    content?: ReactNode;
    executionRef?: string;
    operation?: ComponentProps<typeof StoryOperationCard> & {
      receipt?: StoryScene;
      storyEnd: boolean;
    };
  }[];
  select: (key: string, field?: string) => boolean;
  expand: () => void;
}

export function StoryScriptView({
  authored,
  projection,
  storytelling = projection?.storytelling,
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
  authored?: AuthoredTimeline;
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
  const expandProjection = useCallback(() => setCollapsed(undefined), []);
  const expandStep = authored?.expand ?? expandProjection;
  const flowId = authored?.id ?? projection!.flowId;
  const acts = projection?.acts;
  const projected =
    authored &&
    projection &&
    new Map(
      projection.scenes.map((scene) => [storyProjectionStepKey(scene), scene]),
    );
  const rows = authored?.rows.map(({ key, operation, executionRef }) => {
    const receipt = operation?.receipt;
    const review =
      receipt && executionRef ? projected?.get(executionRef) : undefined;
    return { key, operation, scene: review ?? receipt, reviewable: !!review };
  });
  const scenes = rows
    ? rows.flatMap((row) => row.scene ?? [])
    : (projection?.scenes ?? []);
  const selected = rows?.find((row) => row.operation?.current);
  const selectStep = (sequence: number) => {
    if (!authored) return onActiveStep?.(sequence);
    const row = rows?.find((item) => item.scene?.stepIndex === sequence);
    return !!row && authored.select(row.key);
  };
  const [activity, setActivity] = useState<string>();
  const lines =
    !authored &&
    !sourceStepRefs &&
    (storytelling || acts?.some((act) => act.storytelling))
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
  const currentStep = authored
    ? selected?.scene?.stepIndex
    : (jumpStep ?? activeStep ?? pendingStep ?? scenes[0]?.stepIndex);
  const expandedStep = (
    authored
      ? !selected?.operation?.open
      : jumpStep === undefined && collapsed === currentStep
  )
    ? undefined
    : currentStep;
  const currentScene = authored
    ? selected?.scene
    : scenes.find(({ stepIndex }) => stepIndex === currentStep);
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
  const sceneTracing = useStoryScriptFieldTracing({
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
    onActiveStep: selectStep,
    controlled: authored && {
      field: selected?.operation?.contract.selectedField,
      stepKey: selected?.key,
      select: (key, field) => {
        const row = rows?.find(
          (item) => item.scene && storyProjectionStepKey(item.scene) === key,
        );
        if (row) authored.select(row.key, field);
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
  useLayoutEffect(() => {
    setCollapsed(undefined);
  }, [currentStep, jumpStep, stepFocusVersion]);
  useEffect(() => {
    if (activeStep !== undefined) scrollToActiveStep();
  }, [activeStep, stepFocusVersion]);
  const { previewReceipt, receiptTrace, resetReceiptNavigation } =
    useStoryScriptReceiptNavigation({
      projection,
      timeline,
      currentKey,
      expandedStep,
      engineering,
      selectedField:
        currentScene && sceneTracing(currentScene, true).selectedField,
      stepLabel,
      onActiveStep: selectStep,
      onReturnToStep: (scene, field) => {
        if (authored) {
          const key = storyProjectionStepKey(scene);
          const row = rows?.find(
            (item) => item.scene && storyProjectionStepKey(item.scene) === key,
          );
          return !!row && authored.select(row.key, field);
        }
        if (scene !== currentScene && selectStep(scene.stepIndex) === false)
          return false;
        if (field) sceneTracing(scene, true).selectReceiptField(field);
        return true;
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
        if (activity && !event.target.hasAttribute('data-story-activity'))
          setActivity(undefined);
      }}
      onKeyDown={(event) => {
        const next = adjacentSentence(event);
        if (!next || next === event.target) return;
        if (authored) {
          event.preventDefault();
          next.click();
          next.focus();
          return;
        }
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
      {projection?.provenance === 'simulation' && (
        <p className="text-sm text-muted-foreground">
          本故事包含模拟样例，不代表实际业务记录。
        </p>
      )}
      {cards()}
      {before}
      {(
        rows ??
        scenes.map((scene) => ({
          scene,
          key: storyProjectionStepKey(scene),
          reviewable: true,
        }))
      ).map((row, index) => {
        const { scene, key, reviewable } = row;
        const entry = authored?.rows[index];
        const operation = entry?.operation;
        if (!scene)
          return (
            <Fragment key={key}>
              {entry?.heading}
              {operation ? (
                <StoryOperationCard {...operation} />
              ) : (
                entry?.content
              )}
            </Fragment>
          );
        if (!entry && sourceStepRefs && !sourceStepRefs.has(key)) return null;
        const act = actByStep.get(scene.stepIndex);
        const previousAct = actByStep.get(scenes[index - 1]?.stepIndex);
        const open = operation?.open ?? expandedStep === scene.stepIndex;
        const needsDecision = assumptionsByScene
          .get(scene)
          ?.some(({ status }) => status === 'ai_assumed');
        return (
          <Fragment key={key}>
            {entry?.heading}
            {!entry && act && act !== previousAct && (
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
              operation={operation}
              index={operation ? operation.sequence - 1 : index}
              last={
                index === scenes.length - 1 ||
                actByStep.get(scenes[index + 1]?.stepIndex) !== act ||
                !!following.get(scene.stepIndex)?.length
              }
              id={`${contentId}-${operation?.sequence ?? scene.stepIndex}`}
              flowId={flowId}
              source={projection?.source ?? 'authored'}
              frontier={projection?.prefixProgress?.frontierStepSequence}
              current={currentStep === scene.stepIndex}
              open={open}
              summaryRef={
                activeStep === scene.stepIndex ? activeSummary : undefined
              }
              onToggle={() => {
                if (operation) {
                  resetReceiptNavigation();
                  operation.onToggle();
                  return;
                }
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
              onComment={
                reviewable &&
                (!authored || projection?.composed || scene.origin === 'local')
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
