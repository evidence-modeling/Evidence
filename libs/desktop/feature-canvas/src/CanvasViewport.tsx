import '@xyflow/react/dist/style.css';

import { useMemo, useRef, type CSSProperties, type ReactNode } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  ViewportPortal,
  useReactFlow,
  type EdgeTypes,
  type Viewport,
} from '@xyflow/react';
import { TooltipProvider, cn } from '@evidence/desktop-ui-kit';
import type {
  CanvasContext,
  CanvasViewMode,
  CollapsedContextProjection,
  ContextScope,
  DomainGraphLayout,
  FlowHighlightResult,
} from '@evidence/canvas-interaction';
import {
  primaryNodeIdOf,
  type ModelSelection,
} from '@evidence/model-session/view';
import type {
  DiagnosticIndex,
  DomainGraph,
  SensorIssue,
} from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';
import type { InquiryFocus } from '@evidence/desktop-contracts/agentIpc';
import type {
  CanvasAiIntent,
  ModelOverlay,
} from '@evidence/desktop-contracts/canvas';

import {
  CanvasInteractionProvider,
  type CanvasInteraction,
} from './CanvasInteractionContext';
import {
  CanvasChainPresentationProvider,
  type CanvasChainPresentation,
} from './CanvasChainPresentation';
import { CanvasViewportAnnotations } from './CanvasViewportAnnotations';
import {
  CanvasViewportHud,
  CanvasViewportOverview,
  CanvasViewportPaper,
  CanvasViewportRadar,
  useCanvasViewportControls,
  type CanvasOverviewActions,
} from './CanvasViewportControls';
import { summarizeCards } from './cardSummary';
import { MAX_ZOOM, MIN_ZOOM } from './canvasViewportGeometry';
import {
  FlowActiveBanner,
  type FlowPlaybackControls,
} from './FlowActiveBanner';
import { FulfillmentEdge } from './FulfillmentEdge';
import { NODE_TYPES } from './nodes';
import { NodeXRayPopover } from './nodes/shared/NodeXRayPopover';
import { useCanvasViewportCamera } from './useCanvasViewportCamera';
import { useCanvasViewportFold } from './useCanvasViewportFold';
import type { CanvasFrameRequest } from './useCanvasViewportRequests';
import { useCanvasViewportInspection } from './useCanvasViewportInspection';
import { useCanvasViewportInteraction } from './useCanvasViewportInteraction';
import { storyStepEmphasis } from './state/storyStepEmphasis';
import { useCanvasViewportScene } from './useCanvasViewportScene';
import type {
  CanvasFlowEdge,
  CanvasFlowNode,
  ConvertLayoutInput,
} from './useReactFlowAdapter';

export interface CanvasViewportMemory {
  current: {
    nodeId: string;
    zoom: number;
    scopeId: string | null;
    collapsedContexts?: string;
    offset?: { x: number; y: number };
  } | null;
}

interface CanvasViewportProps {
  chain?: CanvasChainPresentation;
  viewportMemory?: CanvasViewportMemory;
  graph: DomainGraph;
  onQuickMutate?: CanvasInteraction['onQuickMutate'];
  routeLabels?: CanvasInteraction['routeLabels'];
  projection?: CollapsedContextProjection;
  domainFocus?: ReactNode;
  onOpenDomain?: (id: string) => void;
  onViewConcept?: CanvasInteraction['onViewConcept'];
  onFoldContext?: (id: string, collapsed: boolean) => void;
  onRevealCollapsedNode?: CanvasInteraction['onRevealCollapsedNode'];
  overviewActions?: CanvasOverviewActions;
  layout: DomainGraphLayout;
  document: DomainModelDocument;
  viewMode: CanvasViewMode;
  selection: ModelSelection;
  inquiryPreview?: InquiryFocus | null;
  flowHighlight?: FlowHighlightResult | null;
  playback?: FlowPlaybackControls;
  visible?: boolean;
  expanded?: boolean;
  readingTargetId?: string;
  activeFlowStep?: number | null;
  previewFlowStep?: number | null;
  onSelectFlowStep?: (sequence: number | null) => void;
  onPreviewFlowStep?: (sequence: number | null) => void;
  onClearFlow?: () => void;
  onEscapeFlow?: () => void;
  focusRequest: CanvasFocusRequest | null;
  onConsumeFocusRequest?: (token: number) => void;
  zoomCommand: { direction: ZoomDirection; token: number } | null;
  hud?: (controls: CanvasHudControls) => ReactNode;
  overlay?: ModelOverlay | null;
  diagnostics?: DiagnosticIndex;
  onOpenIssues?: (issues: readonly SensorIssue[]) => void;
  scope?: ContextScope | null;
  selectedScope?: string | null;
  scopeGroups?: readonly CanvasContext[];
  suspendFlowShortcuts?: boolean;
  companionFlowControls?: boolean;
  companionSchema?: boolean;
  selectStoryOnActivate?: boolean;
  storySummaries?: ConvertLayoutInput['storySummaries'];
  storyScenes?: ConvertLayoutInput['storyScenes'];
  receiptEvidencePath?:
    | (NonNullable<ConvertLayoutInput['activeStoryPath']> & {
        targetId: string;
      })
    | null;
  traceHop?: ConvertLayoutInput['traceHop'];
  onDispatchIntent?: (intent: CanvasAiIntent) => Promise<boolean>;
  frameRequest?: CanvasFrameRequest;
  onScopeChange?: (contextId: string | null) => void;
  onSelectNode: CanvasInteraction['onSelectNode'];
  onSelectEdge: CanvasInteraction['onSelectEdge'];
  onClearSelection: () => void;
}

export type CanvasViewTransform = Viewport;

export type CanvasFocusRequest = {
  token: number;
  aboveAiDock?: boolean;
  focusElement?: boolean;
} & (
  | { nodeId: string }
  | { nodeIds: readonly string[] }
  | { edgeId: string }
  | { viewport: CanvasViewTransform }
  | { fit: 'graph' | 'scope' }
);

export type ZoomDirection = 'in' | 'out' | 'fit' | 'reset' | 'selection';

export type CanvasGridStyle = 'dots' | 'lines' | 'none';

export interface CanvasHudControls {
  zoom: number;
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom: () => void;
  fitToContent: () => void;
  grid: CanvasGridStyle;
  onGridChange: (grid: CanvasGridStyle) => void;
  minimapOpen: boolean;
  onToggleMinimap: () => void;
}

const PAN_MOUSE_BUTTONS = [0, 1, 2];
const noop = () => undefined;

const EDGE_TYPES = {
  fulfillmentEdge: FulfillmentEdge,
} satisfies EdgeTypes;

export const CanvasViewport = (props: CanvasViewportProps) => (
  <ReactFlowProvider>
    <TooltipProvider>
      <CanvasChainPresentationProvider graph={props.graph} chain={props.chain}>
        <CanvasSurface {...props} />
      </CanvasChainPresentationProvider>
    </TooltipProvider>
  </ReactFlowProvider>
);

const CanvasSurface = ({
  graph,
  projection,
  onFoldContext,
  onRevealCollapsedNode,
  overviewActions,
  onOpenDomain,
  onViewConcept,
  domainFocus,
  onQuickMutate,
  routeLabels,
  onDispatchIntent,
  layout,
  document,
  viewMode,
  selection,
  inquiryPreview,
  flowHighlight = null,
  playback,
  visible = true,
  expanded = false,
  readingTargetId,
  activeFlowStep = null,
  previewFlowStep = null,
  onSelectFlowStep = noop,
  onPreviewFlowStep = noop,
  onClearFlow = noop,
  onEscapeFlow,
  focusRequest = null,
  onConsumeFocusRequest,
  zoomCommand = null,
  hud,
  viewportMemory,
  overlay = null,
  diagnostics,
  onOpenIssues,
  scope = null,
  selectedScope = null,
  scopeGroups = layout.contextGroups,
  onScopeChange,
  suspendFlowShortcuts = false,
  companionFlowControls = false,
  companionSchema = false,
  selectStoryOnActivate = companionFlowControls,
  storySummaries,
  storyScenes,
  receiptEvidencePath,
  traceHop,
  frameRequest,
  onSelectNode,
  onSelectEdge,
  onClearSelection,
}: CanvasViewportProps) => {
  const stepPath = useMemo(
    () =>
      companionFlowControls && !receiptEvidencePath
        ? storyStepEmphasis(
            layout,
            flowHighlight,
            activeFlowStep ?? previewFlowStep,
          )
        : null,
    [
      companionFlowControls,
      receiptEvidencePath,
      layout,
      flowHighlight,
      previewFlowStep,
      activeFlowStep,
    ],
  );
  const sourceHop =
    traceHop && receiptEvidencePath?.nodeIds.has(traceHop.entityId)
      ? traceHop
      : undefined;
  const traceTargetId =
    traceHop &&
    (projection?.hiddenOwners.get(traceHop.entityId) ?? sourceHop?.entityId);
  const canvasVisible = visible && !domainFocus;
  const drawable = layout.nodes.length > 0 || layout.contextGroups.length > 0;
  const cameraMode = playback?.cameraMode ?? 'auto';
  const viewport = useReactFlow<CanvasFlowNode, CanvasFlowEdge>();
  const canvasRef = useRef<HTMLDivElement>(null);
  const overviewToolbarRef = useRef<HTMLDivElement>(null);
  const controls = useCanvasViewportControls();

  const { collapsedContexts, onFoldAtButton } = useCanvasViewportFold({
    canvasRef,
    viewport,
    projection,
    keepAnchor: companionFlowControls,
    onFoldContext,
  });
  const summaries = useMemo(
    () => summarizeCards(document, graph),
    [document, graph],
  );
  const primaryId = primaryNodeIdOf(selection);
  const inspection = useCanvasViewportInspection({
    canvasRef,
    layout,
    scope,
    summaries,
    primaryId,
    xrayEnabled: companionSchema || (viewMode === 'standard' && !flowHighlight),
    onClearSelection,
  });
  const { hoveredEdgeId, setHoveredEdgeId, xray } = inspection;
  const storyPath = receiptEvidencePath ?? stepPath;
  const { nodes, edges, liveChain } = useCanvasViewportScene({
    layout,
    graph,
    projection,
    selection,
    flowHighlight,
    activeFlowStep,
    activeStoryPath: companionFlowControls ? storyPath : null,
    storySummaries,
    storyScenes,
    traceHop: sourceHop,
    scope,
    overlay,
    summaries,
    hoveredEdgeId,
    diagnostics,
    primaryId,
  });
  const { zoom, viewportWidth, onMoveStart, runHudCommand } =
    useCanvasViewportCamera({
      viewport,
      canvasRef,
      overviewToolbarRef,
      layout,
      graph,
      scope,
      sourceHopId: traceTargetId,
      followTargetId: receiptEvidencePath?.targetId ?? readingTargetId,
      expanded,
      explicitLocation: focusRequest !== null,
      flowHighlight,
      activeFlowStep,
      companionFlowControls,
      cameraMode,
      onCameraModeChange: playback?.onCameraModeChange,
      frameRequest,
      focusRequest,
      onConsumeFocusRequest,
      zoomCommand,
      viewportMemory,
      selection,
      primaryId,
      setHoveredEdgeId,
      collapsedContexts,
      canvasVisible,
      domainFocused: !!domainFocus,
    });
  const interaction = useCanvasViewportInteraction({
    graph,
    viewMode,
    routeLabels,
    flowActive: !!flowHighlight,
    activeFlowId: flowHighlight?.storyId,
    companionFlowControls,
    selectStoryOnActivate,
    playback,
    activeFlowStep,
    onSelectFlowStep,
    onPreviewFlowStep,
    onHoverEdge: setHoveredEdgeId,
    projection,
    onOpenDomain,
    onViewConcept,
    onFoldContext: onFoldAtButton,
    onRevealCollapsedNode,
    onQuickMutate,
    onDispatchIntent,
    onSelectNode,
    onSelectEdge,
  });

  return (
    <div
      ref={canvasRef}
      className={cn(
        '@container/canvas relative h-full w-full min-h-0 min-w-0 flex-1 overflow-clip',
        viewMode === 'standard' ? 'bg-canvas-dev-bg' : 'bg-background',
      )}
      data-region="canvas-viewport"
      data-canvas-mode={viewMode}
      data-live-chain={liveChain}
      data-flow-id={flowHighlight?.storyId}
      data-receipt-evidence={!!receiptEvidencePath || undefined}
      data-camera-mode={companionFlowControls ? cameraMode : undefined}
      onKeyDown={inspection.onKeyDown}
      style={
        flowHighlight
          ? ({ '--flow-inverse-zoom': 1 / zoom } as CSSProperties)
          : undefined
      }
    >
      {viewMode === 'standard' && (
        <span
          aria-hidden="true"
          data-evidence-capture-hide=""
          className="pointer-events-none absolute inset-x-0 top-0 z-30 h-0.5 bg-dev-accent"
        />
      )}
      <div
        className="h-full w-full"
        inert={!!domainFocus}
        hidden={!!domainFocus}
      >
        <CanvasInteractionProvider value={interaction}>
          <ReactFlow<CanvasFlowNode, CanvasFlowEdge>
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            minZoom={MIN_ZOOM}
            maxZoom={MAX_ZOOM}
            nodesDraggable={false}
            nodesConnectable={false}
            nodesFocusable={false}
            edgesFocusable={false}
            // React Flow sets inline overflow:hidden, which lets native focus
            // scroll a partially clipped target independently of the camera.
            className="overflow-clip!"
            deleteKeyCode={null}
            zIndexMode="manual"
            elementsSelectable={false}
            selectionKeyCode={null}
            multiSelectionKeyCode={null}
            panOnDrag={PAN_MOUSE_BUTTONS}
            panOnScroll
            zoomOnScroll={false}
            zoomOnPinch
            zoomOnDoubleClick={false}
            preventScrolling
            onMoveStart={onMoveStart}
            onPaneClick={onClearSelection}
            onNodeMouseEnter={inspection.onNodeMouseEnter}
            onNodeMouseLeave={inspection.onNodeMouseLeave}
            onNodeClick={inspection.onNodeClick}
            aria-label="履约模型画布"
          >
            <CanvasViewportPaper
              viewMode={viewMode}
              grid={controls.grid}
              companionFlowControls={companionFlowControls}
            />

            <ViewportPortal>
              <div
                data-region="canvas-stage"
                className="pointer-events-none absolute"
                style={{
                  left: layout.bounds.x,
                  top: layout.bounds.y,
                  width: Math.max(1, layout.bounds.width),
                  height: Math.max(1, layout.bounds.height),
                }}
              />
            </ViewportPortal>

            {xray && (
              <NodeXRayPopover
                key={xray.entity.id}
                {...xray}
                graph={graph}
                companion={companionSchema}
              />
            )}
            <CanvasViewportAnnotations
              graph={graph}
              layout={layout}
              projection={projection}
              scope={scope}
              canvasVisible={canvasVisible}
              inquiryPreview={inquiryPreview}
              overlay={overlay}
              diagnostics={diagnostics}
              onOpenIssues={onOpenIssues}
            />
            {drawable && controls.minimapOpen && <CanvasViewportRadar />}
          </ReactFlow>
        </CanvasInteractionProvider>
      </div>
      {domainFocus}

      {flowHighlight && !companionFlowControls && (
        <div className="pointer-events-none absolute inset-x-2 top-24 z-30">
          <FlowActiveBanner
            playback={playback}
            flow={flowHighlight}
            activeStep={activeFlowStep}
            previewStep={previewFlowStep}
            onSelectStep={onSelectFlowStep}
            onClear={onClearFlow}
            onEscape={onEscapeFlow}
            shortcuts={!overlay && !suspendFlowShortcuts}
          />
        </div>
      )}

      {!domainFocus && (drawable || scopeGroups.length > 0) && (
        <CanvasViewportOverview
          compact={companionFlowControls || viewportWidth < 680}
          scopeGroups={scopeGroups}
          selectedScope={scope?.contextId ?? selectedScope}
          onScopeChange={onScopeChange}
          viewMode={viewMode}
          overviewActions={overviewActions}
          overviewToolbarRef={overviewToolbarRef}
          getViewport={viewport.getViewport}
        />
      )}
      {!domainFocus && hud && (drawable || selection.kind !== 'none') && (
        <CanvasViewportHud
          {...controls}
          hud={hud}
          zoom={zoom}
          runHudCommand={runHudCommand}
        />
      )}
    </div>
  );
};
