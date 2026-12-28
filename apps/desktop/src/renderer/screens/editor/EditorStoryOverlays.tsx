import { canonicalStepRef } from '@evidence/schema';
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
import { domainStorySources } from './domainStorySources';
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
}) {
  const { tool } = surfaces;
  const { modelActionsBlocked } = modeling;
  const { domain, comparison } = stage;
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
          sources={domainStorySources(
            state.graph,
            playback.localFlows,
            domain.contextRef,
            stage.lifecycle?.steps.find(
              ({ id }) =>
                domain.stepRef === canonicalStepRef(stage.lifecycle.id, id),
            )?.entityRef,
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
          stories={stage.domainStories}
          activeStoryId={domain.domainStoryId}
          onSelectStory={(item) => surfaces.selectDomainStory(item.id)}
          activeRef={debug.domainStepRef}
          label={(id) => state.graph.getEntity(id)?.label ?? id}
          onBack={surfaces.exitDomain}
          onSelectStep={(item, step) =>
            surfaces.selectDomainStep(
              item.id,
              step.entityRef,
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
              onVisit={({
                flowId,
                stepRef,
                variantStoryId,
                fieldName,
                restoreState,
              }) => {
                const flow = playback.localFlows.find(
                  ({ flowId: id }) => id === flowId,
                );
                const step = flow?.steps.find(({ ref }) => ref === stepRef);
                if (!step || !flow) return false;
                if (!flow.journey && step.origin !== 'local') {
                  const owner = playback.localFlows.find(
                    ({ flowId }) => flowId === step.storyId,
                  );
                  const source = owner?.steps.find(
                    ({ origin, stepId }) =>
                      origin === 'local' && stepId === step.stepId,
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
              }}
              onDraft={(intent, { revision, stepRef, ...target }) => {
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
