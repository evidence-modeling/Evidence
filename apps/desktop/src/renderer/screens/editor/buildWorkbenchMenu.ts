import { buildStoryToolGroups } from './storyToolGroups';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { useStoryReviewComments } from '@evidence/desktop-feature-story';
import type { WorkbenchReading } from './useWorkbenchReading';
import type { WorkbenchTriage } from './useWorkbenchTriage';
import type { WorkbenchDelivery } from './useWorkbenchDelivery';
import type { EditorPlayback } from './useEditorPlayback';
import type { WorkbenchChecks } from './useWorkbenchChecks';
import type { WorkbenchStage } from './useWorkbenchStage';
import type { WorkbenchHealth } from './useWorkbenchHealth';
import type { WorkbenchStep } from './useWorkbenchStep';
import type { WorkbenchStoryActions } from './useWorkbenchStoryActions';
import type { useWorkspaceCommands } from './useWorkspaceCommands';

export function buildWorkbenchMenu({
  surfaces,
  reviewComments,
  annotations,
  triage,
  hub,
  playback,
  checks,
  stage,
  health,
  stepInfo,
  storyActions,
  commandsUI,
}: {
  surfaces: EditorSurfaces;
  reviewComments: ReturnType<typeof useStoryReviewComments>;
  annotations: WorkbenchReading;
  triage: WorkbenchTriage;
  hub: WorkbenchDelivery;
  playback: EditorPlayback;
  checks: WorkbenchChecks;
  stage: WorkbenchStage;
  health: WorkbenchHealth;
  stepInfo: WorkbenchStep;
  storyActions: WorkbenchStoryActions;
  commandsUI: ReturnType<typeof useWorkspaceCommands>;
}) {
  const { selectedFlowId } = surfaces;
  const { activeField } = annotations;
  const { storyTriage } = triage;
  const { delivery } = hub;
  const { story } = playback;
  const { externalConflict, deliveryDebugAnalysis } = checks;
  const { activeStory } = stage;
  const { storyProgress } = health;
  const { stepRouteId } = stepInfo;
  const { storyToolsFlowId } = storyActions;
  const { commands } = commandsUI;
  const fields = story.scene
    ? [
        ...story.scene.documentCard.submittedFields,
        ...story.scene.documentCard.systemFields,
        ...(story.scene.timing.rawIso
          ? [{ name: 'asOf', label: '演练时点' }]
          : []),
      ]
    : [];
  const selectedProgress = selectedFlowId
    ? storyProgress.get(selectedFlowId)
    : undefined;
  const deliveryProgress =
    story.projection?.prefixProgress?.modelingReadyPrefixLength !== undefined &&
    selectedProgress?.exampleReady !== undefined
      ? selectedProgress.exampleReady + '/' + selectedProgress.total
      : undefined;
  const storyToolGroups = buildStoryToolGroups({
    deliveryProgress,
    source: activeStory?.source,
    hasStep: !!story.scene,
    pendingReviewCount:
      storyTriage?.filter((item) => !item.processed).length ?? 0,
    commentCount: reviewComments.forFlow(selectedFlowId).length,
    hasReviewableFields: fields.length > 0,
    activeFieldLabel: fields.find((field) => field.name === activeField)?.label,
    chainState: externalConflict
      ? 'conflict'
      : delivery.error
        ? 'error'
        : !deliveryDebugAnalysis
          ? 'syncing'
          : !stepRouteId
            ? 'unbound'
            : 'ready',
    commands,
  });
  const contextualCommands = storyToolsFlowId
    ? storyToolGroups.flatMap((group) =>
        group.actions
          .filter((action) =>
            [
              'story.review-step',
              'story.review-history',
              'story.review-fields',
              'story.diagnostics',
            ].includes(action.id),
          )
          .map((action) => ({
            id: action.id,
            title: action.label,
            icon: action.icon,
            category: 'view' as const,
            disabled: !!action.unavailable,
            subtitle: action.unavailable ?? action.hint,
            perform: action.run,
          })),
      )
    : [];

  return { deliveryProgress, storyToolGroups, contextualCommands };
}

export type WorkbenchMenu = ReturnType<typeof buildWorkbenchMenu>;
