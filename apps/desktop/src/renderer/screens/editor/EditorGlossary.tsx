import { ConceptGlossaryDialog } from '@evidence/desktop-feature-ledger';
import type { StoryExecutionPlan } from '@evidence/model-core';
import { EntityStoryLocation } from './EntityStoryLocation';
import type { remoteProjection } from '../../state/remoteProjection';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { WorkbenchCanvas } from './useWorkbenchCanvas';
import type { WorkbenchChecks } from './useWorkbenchChecks';
import type { WorkbenchStage } from './useWorkbenchStage';
import type { WorkbenchHandoff } from './useWorkbenchHandoff';
import type { WorkbenchReturn } from './useWorkbenchReturn';

export function EditorGlossary({
  plans,
  projection,
  surfaces,
  state,
  modeling,
  canvas,
  checks,
  stage,
  glossaryNav,
  returnPath,
}: {
  projection: ReturnType<typeof remoteProjection>;
  plans: readonly StoryExecutionPlan[];
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  modeling: EditorModeling;
  canvas: WorkbenchCanvas;
  checks: WorkbenchChecks;
  stage: WorkbenchStage;
  glossaryNav: WorkbenchHandoff;
  returnPath: WorkbenchReturn;
}) {
  const { glossaryOpen, selectedFlowId, tool } = surfaces;
  const { modelActionsBlocked } = modeling;
  return (
    <ConceptGlossaryDialog
      plans={plans}
      {...glossaryNav.glossary.reading}
      workspaceId={projection.handle}
      records={canvas.searchRecords}
      open={glossaryOpen}
      onClose={glossaryNav.glossary.close}
      onReturn={glossaryNav.glossary.close}
      returnLabel={
        returnPath.target?.kind === 'glossary'
          ? tool.label
          : (
                canvas.readingSource
                  ? canvas.readingSource.current
                  : selectedFlowId
              )
            ? '返回故事'
            : '返回画布'
      }
      onCloseAutoFocus={(event) =>
        surfaces.restoreSurfaceFocus(event, 'glossary')
      }
      projectName={state.project.name}
      diagnostics={checks.sensors.report ? checks.diagnostics : null}
      diagnosticsComplete={checks.diagnosticsComplete}
      diagnosticsNotice={checks.diagnosticsNotice}
      routes={checks.glossarySearchRoutes}
      initiallyTechnical={checks.engineering}
      onAsk={
        modelActionsBlocked || modeling.ai?.aiConfigured === false
          ? undefined
          : (question) => {
              tool.open(
                {
                  source: 'glossary',
                  target: { kind: 'conversation' },
                  reading: glossaryNav.glossary.reading,
                },
                () => {
                  const contextId = glossaryNav.glossaryQuestion.open(question);
                  if (contextId) return { kind: 'conversation', contextId };
                  stage.setAnnouncement(
                    '当前无法发起解读，请核对模型版本和 AI 配置。',
                  );
                  surfaces.restoreGlossary();
                  return false;
                },
              );
            }
      }
      onRevealOnGraph={(id) =>
        glossaryNav.handoffTool(
          'glossary',
          { kind: 'entity', entityId: id },
          () => {
            if (!state.graph.getEntity(id)) return false;
            surfaces.suspendChainDebug();
            canvas.revealOnGraph(id);
            return true;
          },
        )
      }
      onLocateStory={glossaryNav.locateGlossaryStory}
      canDebug={(item) =>
        !item.read && !!glossaryNav.glossary.binding(item)?.routeId
      }
      onDebug={glossaryNav.debugGlossaryStep}
      canViewContract={(item) => !!glossaryNav.glossaryRoute(item)}
      onViewContract={(item) => {
        const routeId = glossaryNav.glossaryRoute(item);
        if (routeId)
          glossaryNav.openGlossaryContract(
            routeId,
            item.entityId,
            item.attribute,
            item,
          );
      }}
      onViewRoute={
        checks.deliveryDebugAnalysis
          ? glossaryNav.openGlossaryContract
          : undefined
      }
      renderStoryAction={(id) => {
        const locations = canvas.entityStoryTargets.get(id);
        return (
          <>
            <EntityStoryLocation
              label="查看故事"
              targets={locations}
              onLocate={({ flowId, stepKey }) => {
                if (stepKey)
                  glossaryNav.locateGlossaryStory({
                    flowId,
                    stepKey,
                    entityId: id,
                  });
              }}
            />
            <EntityStoryLocation
              label="链式联调"
              targets={locations?.filter(
                ({ flowId, stepKey }) =>
                  stepKey && glossaryNav.glossary.binding({ flowId, stepKey }),
              )}
              onLocate={({ flowId, stepKey }) => {
                if (stepKey) glossaryNav.debugGlossaryStep({ flowId, stepKey });
              }}
            />
          </>
        );
      }}
    />
  );
}
