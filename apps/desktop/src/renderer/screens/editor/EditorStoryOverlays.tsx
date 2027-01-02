import { canonicalStepRef } from '@evidence/schema';
import { useQueries } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { resolveStoryTraces } from '@evidence/model-core';
import {
  ambiguousConditions,
  caseResult,
  scenarioInputIdentity,
  scenarioReplayQuery,
  sharedScenarioCalls,
} from './scenarioResults';
import {
  DomainBoundaryZoomView,
  StoryVariationComparison,
} from '@evidence/desktop-feature-story';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  toast,
} from '@evidence/desktop-ui-kit';
import { lifecycleSources } from './lifecycleSources';
import { ComparisonChecks } from './ComparisonChecks';
import { StoryVariantComparison } from './StoryVariantComparison';
import type { WorkbenchHealth } from './useWorkbenchHealth';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { EditorReview } from './useEditorReview';
import type { WorkbenchTriage } from './useWorkbenchTriage';
import type { WorkbenchDelivery } from './useWorkbenchDelivery';
import type { EditorPlayback } from './useEditorPlayback';
import type { WorkbenchChecks } from './useWorkbenchChecks';
import type { WorkbenchStage } from './useWorkbenchStage';
import type { WorkbenchChain } from './useWorkbenchChain';
import type { WorkbenchHandoff } from './useWorkbenchHandoff';
import type { WorkbenchComparison } from './useWorkbenchComparison';

function ExecutionDetails(
  props: React.ComponentProps<typeof StoryVariantComparison>,
) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer">查看执行明细与原文</summary>
      {open && <StoryVariantComparison {...props} />}
    </details>
  );
}

export function EditorStoryOverlays({
  surfaces,
  state,
  modeling,
  review,
  triage,
  hub,
  playback,
  checks,
  stage,
  debug,
  glossaryNav,
  comparisonNav,
  health,
}: {
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  modeling: EditorModeling;
  review: EditorReview;
  triage: WorkbenchTriage;
  hub: WorkbenchDelivery;
  playback: EditorPlayback;
  checks: WorkbenchChecks;
  stage: WorkbenchStage;
  debug: WorkbenchChain;
  glossaryNav: WorkbenchHandoff;
  comparisonNav: WorkbenchComparison;
  health: WorkbenchHealth;
}) {
  const { tool } = surfaces;
  const { modelActionsBlocked } = modeling;
  const { domain, comparison } = stage;
  const hasCases = !!health.discussions.comparisonCases?.length || !!comparison;
  const authoredFlows = useMemo(
    () =>
      hasCases
        ? resolveStoryTraces(state.document, undefined, state.graph)
        : [],
    [hasCases, state.document, state.graph],
  );
  const available =
    state.runtimeConnected &&
    !checks.externalConflict &&
    !checks.pendingPersistence &&
    !state.reloadError &&
    state.persistedRevision === state.persistenceRevision &&
    state.persistence.kind === 'persisted';
  const regressionCases =
    health.discussions.comparisonCases?.filter(
      ({ sourceDigest }) => sourceDigest !== state.sourceDigest,
    ) ?? [];
  const callers = sharedScenarioCalls(authoredFlows, regressionCases);
  const regressionFlows = [
    ...new Set([
      ...regressionCases.map(({ storyId }) => storyId),
      ...callers.map(({ flow }) => flow.flowId),
    ]),
  ];
  const regressionRuns = useQueries({
    queries: regressionFlows.map((flowId) =>
      scenarioReplayQuery(state, flowId, available && health.discussions.ready),
    ),
  });
  const needsReview =
    available &&
    health.discussions.ready &&
    !regressionRuns.some(({ isFetching }) => isFetching) &&
    regressionCases.filter((item) => {
      const flow = authoredFlows.find(({ flowId }) => flowId === item.storyId);
      const result = regressionRuns[regressionFlows.indexOf(item.storyId)];
      return (
        state.sourceDigest !== item.sourceDigest &&
        (result?.isError ||
          (result?.data &&
            (!flow ||
              health.discussions.comparisonCases?.some((other) =>
                ambiguousConditions(item, other),
              ) ||
              scenarioInputIdentity(flow, item.stepRef) !==
                item.inputIdentity ||
              caseResult(result.data, item).label !== '符合独立预期')))
      );
    }).length;
  const callersWithoutExpectation = callers.filter(({ flow, step, fields }) => {
    const recorded = health.discussions.comparisonCases?.filter(
      ({ storyId, stepRef }) => storyId === flow.flowId && stepRef === step.ref,
    );
    return [...fields].some(
      (field) => !recorded?.some((item) => item.field === field),
    );
  }).length;
  useEffect(() => {
    if (
      available &&
      health.discussions.ready &&
      (needsReview || callersWithoutExpectation) &&
      !comparison
    )
      toast.info(
        `v${state.persistenceRevision} · ${[
          needsReview ? `${needsReview} 条预期待核对` : '',
          callersWithoutExpectation
            ? `${callersWithoutExpectation} 次共享调用缺少独立预期`
            : '',
        ]
          .filter(Boolean)
          .join('，')}。可在「双例对照」查看。`,
      );
  }, [
    available,
    health.discussions.ready,
    needsReview,
    callersWithoutExpectation,
    comparison,
    state.persistenceRevision,
  ]);
  function visitComparisonStep({
    flowId,
    stepRef,
    fieldName,
    variantStoryId,
    restoreState,
  }: {
    flowId: string;
    stepRef: string;
    fieldName?: string;
    variantStoryId?: string;
    restoreState?: React.ComponentProps<
      typeof StoryVariationComparison
    >['restoreState'];
  }) {
    if (!comparison) return false;
    const flow = playback.localFlows.find(({ flowId: id }) => id === flowId);
    const step = flow?.steps.find(({ ref }) => ref === stepRef);
    if (!step || !flow) return false;
    if (
      !flow.composed &&
      !step.referenceCall &&
      !step.callStack?.length &&
      step.origin !== 'local'
    ) {
      const owner = playback.localFlows.find(
        ({ flowId }) => flowId === step.storyId,
      );
      const source = owner?.steps.find(
        ({ origin, stepId }) => origin === 'local' && stepId === step.stepId,
      );
      if (!owner || !source) return false;
      flowId = owner.flowId;
      stepRef = source.ref;
    }
    const located = playback.locate({
      flowId,
      stepKey: stepRef,
      fieldName,
      engineering: checks.engineering,
      source: 'receipt',
      viaLabel: '双例同屏对照',
    });
    if (located) {
      glossaryNav.setComparisonState(restoreState);
      tool.open({
        source: 'comparison',
        target: {
          kind: 'story',
          flowId,
          stepRef,
          fieldName,
          stage: { ...comparison, variantStoryId },
        },
      });
    }
    return located;
  }
  return (
    <>
      {domain && stage.boundary && (
        <DomainBoundaryZoomView
          title={
            triage.contextLabels.get(domain.contextRef) ?? domain.contextRef
          }
          contextRef={domain.contextRef}
          parentTitle={stage.activeStory?.flowTitle}
          onOpenRelated={surfaces.openDomain}
          onGoBack={
            surfaces.canMoveDomainBack
              ? () => surfaces.moveDomain('past')
              : undefined
          }
          onGoForward={
            surfaces.canMoveDomainForward
              ? () => surfaces.moveDomain('future')
              : undefined
          }
          sources={lifecycleSources(
            state.graph,
            playback.localFlows,
            domain.contextRef,
            stage.lifecycle?.steps.find(
              ({ id }) =>
                domain.stepRef === canonicalStepRef(stage.lifecycle.id, id),
            )?.objectRef,
          )}
          onOpenSource={({ flowId, stepRef, fieldName }) => {
            if (
              !playback.locate({
                flowId,
                stepKey: stepRef,
                fieldName,
                source: 'receipt',
                viaLabel: '聚合生命周期',
              })
            )
              stage.setAnnouncement('来源步骤已变化，请重新选择。');
            else
              tool.open({
                source: 'domain',
                target: {
                  kind: 'story',
                  flowId,
                  stepRef,
                  fieldName,
                  stage: domain,
                },
              });
          }}
          boundary={stage.boundary}
          stories={stage.lifecycles}
          activeStoryId={domain.lifecycleId}
          onSelectStory={(item) => surfaces.selectLifecycle(item.id)}
          activeRef={debug.domainStepRef}
          label={(id) => state.graph.getEntity(id)?.label ?? id}
          onBack={surfaces.exitDomain}
          onSelectStep={(item, step) =>
            surfaces.selectDomainStep(
              item.id,
              step.objectRef,
              `${item.id}#${step.id}`,
            )
          }
          engineering={checks.engineering}
          graph={state.graph}
          routes={hub.currentAnalysis?.candidateRoutes}
          exportedRoutes={hub.currentAnalysis?.reviewRoutes}
          revision={hub.currentAnalysis?.revision ?? state.persistenceRevision}
          resolveChainDebug={debug.resolveStepDebug}
          onOpenChainDebug={
            checks.externalConflict ? undefined : debug.openStepDebug
          }
        />
      )}
      {comparison && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) comparisonNav.closeComparison();
          }}
        >
          <DialogContent
            showClose={false}
            aria-describedby={undefined}
            className="flex h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-[940px] flex-col overflow-hidden sm:h-[calc(100dvh-68px)]"
            data-workbench-comparison=""
            onCloseAutoFocus={(event) =>
              surfaces.restoreSurfaceFocus(event, 'comparison')
            }
          >
            <DialogTitle className="sr-only">双例同屏对照</DialogTitle>
            <StoryVariationComparison
              onViewConcept={glossaryNav.glossary.view}
              renderChecks={(base, variant) => {
                const key = JSON.stringify([
                  state.persistenceId,
                  base.flowId,
                  variant?.flowId,
                ]);
                const before = state.document.stories.find(
                  ({ id }) => id === base.flowId,
                );
                const after =
                  variant &&
                  state.document.stories.find(
                    ({ id }) => id === variant.flowId,
                  );
                return (
                  <div key={key} className="grid gap-2">
                    <ComparisonChecks
                      state={state}
                      base={base}
                      variant={variant}
                      authoredFlows={authoredFlows}
                      discussions={health.discussions}
                      available={available}
                      onLocate={(flowId, stepRef, fieldName) => {
                        if (
                          !visitComparisonStep({
                            flowId,
                            stepRef,
                            fieldName,
                            variantStoryId: variant?.flowId,
                          })
                        )
                          toast.error(
                            '该调用已无法定位，请更新模型后重新核对。',
                          );
                      }}
                    />
                    {available && before && after && (
                      <ExecutionDetails
                        state={state}
                        base={before}
                        variant={after}
                      />
                    )}
                  </div>
                );
              }}
              source={stage.comparisonSource}
              flows={playback.localFlows}
              baseStoryId={comparison.baseStoryId}
              variantStoryId={comparison.variantStoryId}
              originStepRef={
                comparisonNav.comparisonOrigin.current?.location.stepKey
              }
              engineering={checks.engineering}
              analysis={hub.currentAnalysis}
              busy={modelActionsBlocked || checks.externalConflict}
              onBack={() => comparisonNav.closeComparison()}
              restoreState={glossaryNav.comparisonState}
              onSelect={(base, variant) => {
                glossaryNav.setComparisonState(undefined);
                surfaces.openVariationComparison(base, variant);
              }}
              onVisit={visitComparisonStep}
              onDraft={(
                intent,
                { revision, stepRef, mentionedStoryId, ...target },
              ) => {
                const includedStory =
                  target.comparisonFlowId ?? mentionedStoryId;
                const comparisonStories = [
                  comparison.baseStoryId,
                  ...(includedStory ? [includedStory] : []),
                ];
                if (
                  !health.discussions.ready ||
                  health.discussions.comparisonCases?.some(
                    ({ use, storyId }) =>
                      use === 'holdout' && comparisonStories.includes(storyId),
                  )
                ) {
                  toast.error(
                    '先核对本机案例。保留独立例不用于修订；如需采用，请先转为回归例。',
                  );
                  return;
                }
                const base = playback.localFlows.find(
                  ({ flowId, source }) =>
                    flowId === comparison.baseStoryId && source === 'authored',
                );
                if (
                  !base ||
                  (stepRef && !base.steps.some(({ ref }) => ref === stepRef))
                ) {
                  toast.error('主例或变化步骤已变化，请重新选择。');
                  return;
                }
                if (
                  target.comparisonStepRef &&
                  !playback.localFlows.some(
                    ({ flowId, steps }) =>
                      flowId === target.comparisonFlowId &&
                      steps.some(({ ref }) => ref === target.comparisonStepRef),
                  )
                ) {
                  toast.error('对照例变化步骤已变化，请重新选择。');
                  return;
                }
                const origin = comparisonNav.comparisonOrigin.current?.location;
                const result = modeling.stageComposerDraft(
                  intent,
                  {
                    label: '双例同屏对照',
                    comparisonStories,
                    selection: { flowId: base.flowId, stepRef },
                    review: { revision, target },
                    ...(intent.readOnly && { readOnly: true as const }),
                  },
                  origin && { flowId: origin.flowId, stepRef: origin.stepKey },
                );
                if (!result.accepted) {
                  toast.error(result.reason);
                  return;
                }
                comparisonNav.closeComparison(false);
                review.exit(false);
              }}
            />
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
