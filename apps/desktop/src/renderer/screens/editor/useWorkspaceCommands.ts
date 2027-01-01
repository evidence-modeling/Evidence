import type { StoryReadingLine } from '@evidence/model-core';
import { useMemo, useState } from 'react';
import { toast, CATEGORY_TOKENS } from '@evidence/desktop-ui-kit';
import type { CommandTarget } from '../../components/command/CommandPalette';
import {
  buildCommands,
  type CommandActions,
} from '../../state/commandRegistry';
import { useEditorShortcuts } from '../../state/useEditorShortcuts';
import type { EditorSessionController } from '../../state/useEditorSession';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorModeling } from './useEditorModeling';
import type { CanvasNavigation } from './useCanvasNavigation';
import type { DeliveryTab } from '@evidence/desktop-feature-delivery';
import type { EditorPlayback } from './useEditorPlayback';

interface WorkspaceCommandPorts {
  graphReading: boolean;
  actions: CommandActions;
  sourceSteps?: {
    lines: readonly StoryReadingLine[];
    current?: StoryReadingLine;
    focus: (line: StoryReadingLine) => void;
    filter?: ReadonlySet<string>;
  };
  checkAgain: () => void;
  checking: boolean;
  openDeliveryArtifact: (tab: DeliveryTab) => void;
  openGlossary: () => void;
  closeGlossary: () => void;
  openDelivery: () => void;
  closeDelivery: () => void;
}

export const useWorkspaceCommands = (
  session: EditorSessionController,
  surfaces: EditorSurfaces,
  modeling: EditorModeling,
  requestZoom: CanvasNavigation['requestZoom'],
  playback: EditorPlayback,
  ports: WorkspaceCommandPorts,
) => {
  const { state, flush } = session;
  const { layout, selectedFlowId, allowModelAction, domainFocus, exitDomain } =
    surfaces;
  const { ai, modelActionsBlocked, focusComposer, closeCanvasAi, threadOpen } =
    modeling;
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const commandTargets = useMemo<readonly CommandTarget[]>(
    () =>
      state.semantics.nodes.map((node) => {
        const context = node.contextId
          ? state.semantics.contextGroupById.get(node.contextId)
          : undefined;
        return {
          id: node.nodeId,
          label: node.entity.label,
          category: CATEGORY_TOKENS[node.entity.category].label,
          path: context ? [context.entity.label] : [],
        };
      }),
    [state.semantics],
  );

  const temporaryPaneOpen =
    layout.sidebarOverlay ||
    layout.companionOverlay ||
    layout.companionExpanded;
  const leaveStage = domainFocus
    ? exitDomain
    : surfaces.stageView.kind === 'variation_compare'
      ? surfaces.exitStageView
      : selectedFlowId
        ? surfaces.escapeFlow
        : undefined;
  const dismiss = temporaryPaneOpen
    ? layout.closeOverlay
    : threadOpen
      ? closeCanvasAi
      : (leaveStage ??
        (!surfaces.glossaryOpen && !surfaces.deliveryOpen
          ? () => state.session.clearSelection()
          : undefined));
  const readingStory =
    surfaces.stageView.kind === 'story' && ports.graphReading;
  const source = ports.sourceSteps;
  function adjacent(direction: -1 | 1) {
    if (!source || surfaces.stageView.kind !== 'story') return;
    const { lines, current, filter, focus } = source;
    const index = current
      ? lines.indexOf(current)
      : lines.findIndex(
          (line) => (!filter || filter.has(line.key)) && !!line.operation,
        );
    for (
      let i = index + direction;
      i >= 0 && i < lines.length;
      i += direction
    ) {
      const line = lines[i]!;
      if (!filter || filter.has(line.key)) return () => focus(line);
    }
    return undefined;
  }
  const commands = buildCommands({
    ...ports.actions,
    'model.flush':
      !modelActionsBlocked && state.persistence.kind !== 'conflict'
        ? () => {
            if (allowModelAction()) void flush();
          }
        : undefined,
    'model.undo':
      !modelActionsBlocked && state.canUndo
        ? () => {
            if (allowModelAction())
              void state.session
                .undo()
                .catch((error) => toast.error(String(error)));
          }
        : undefined,
    'model.redo':
      !modelActionsBlocked && state.canRedo
        ? () => {
            if (allowModelAction())
              void state.session
                .redo()
                .catch((error) => toast.error(String(error)));
          }
        : undefined,
    'view.canvas-lens': surfaces.toggleCanvasLens,
    'view.sidebar': layout.toggleSidebar,
    'view.companion': layout.toggleCompanionGraph,
    'view.concept-glossary': surfaces.glossaryOpen
      ? ports.closeGlossary
      : ports.openGlossary,
    'delivery.contract': surfaces.deliveryOpen
      ? ports.closeDelivery
      : ports.openDelivery,
    'delivery.openapi': () => ports.openDeliveryArtifact('openapi'),
    'delivery.diff': () => ports.openDeliveryArtifact('diff'),
    'delivery.bruno': () => ports.openDeliveryArtifact('bruno'),
    'diagnostics.rerun': ports.checking ? undefined : ports.checkAgain,
    'model.storming': focusComposer,
    'view.settings': ai?.openUnifiedSettings,
    'ai-settings': ai?.openSettings,
    'view.shortcuts': () => setShortcutsOpen(true),
    'view.palette': () => setPaletteOpen(true),
    'view.dismiss': dismiss,
    'view.zoom-selection':
      state.selection.kind === 'none'
        ? undefined
        : () => requestZoom('selection'),
    'view.zoom-in': () => requestZoom('in'),
    'view.zoom-out': () => requestZoom('out'),
    'view.zoom-fit': () => requestZoom('fit'),
    'view.zoom-reset': () => requestZoom('reset'),
    'story.previous-step': source
      ? adjacent(-1)
      : readingStory && playback.story.canPrevious
        ? playback.story.previous
        : undefined,
    'story.next-step': source
      ? adjacent(1)
      : readingStory && playback.story.canNext
        ? playback.story.next
        : undefined,
    'story.back': ports.graphReading
      ? playback.controls.navigation?.back
      : undefined,
    'story.forward': ports.graphReading
      ? playback.controls.navigation?.forward
      : undefined,
  });
  useEditorShortcuts(commands, {
    handoffModal: surfaces.tool.handoffModal,
    temporaryPaneOpen,
  });

  return {
    commands,
    commandTargets,
    paletteOpen,
    setPaletteOpen,
    shortcutsOpen,
    setShortcutsOpen,
  };
};
