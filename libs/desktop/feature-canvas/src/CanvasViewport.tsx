// The engine ships its structural styles beside its JavaScript; the layer must
// travel with the component, not with the app that happens to host it.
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
  CanvasViewportReadingToggle,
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
import { ReadingStepNeighbors } from './ReadingStepNeighbors';
import { useCanvasViewportCamera } from './useCanvasViewportCamera';
import { useCanvasViewportFold } from './useCanvasViewportFold';
import type { CanvasFrameRequest } from './useCanvasViewportRequests';
import { useCanvasViewportInspection } from './useCanvasViewportInspection';
import { useCanvasViewportInteraction } from './useCanvasViewportInteraction';
import { useCanvasViewportReading } from './useCanvasViewportReading';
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
    /** World-space offset from the anchor's centre to the user's reading position. */
    offset?: { x: number; y: number };
  } | null;
}

interface CanvasViewportProps {
  chain?: CanvasChainPresentation;
  /** App-owned transient camera, retained when a table/split remounts the canvas. */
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
  /** A read-only reference preview, independent of selection and review marks. */
  inquiryPreview?: InquiryFocus | null;
  flowHighlight?: FlowHighlightResult | null;
  playback?: FlowPlaybackControls;
  /** A clipped, mounted canvas defers step following until shown. */
  visible?: boolean;
  activeFlowStep?: number | null;
  previewFlowStep?: number | null;
  onSelectFlowStep?: (sequence: number | null) => void;
  onPreviewFlowStep?: (sequence: number | null) => void;
  onClearFlow?: () => void;
  onEscapeFlow?: () => void;
  /** Incremented by navigation to reveal a canvas object or group. */
  focusRequest: CanvasFocusRequest | null;
  onConsumeFocusRequest?: (token: number) => void;
  /**
   * Keyboard view commands, one token per key press.
   *
   * `fit` and `reset` travel the same channel as `in`/`out` because the viewport
   * owns the zoom that the chord is about: the app presses one key and the
   * canvas decides what "100%" or "fit" means for the current stage size.
   */
  zoomCommand: { direction: ZoomDirection; token: number } | null;
  /** Supplies viewport controls to the workspace's floating toolbar. */
  hud?: (controls: CanvasHudControls) => ReactNode;
  /** Rings the objects a pending agent patch touches. */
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
  storyRange?: 'step' | 'story';
  storySummaries?: ConvertLayoutInput['storySummaries'];
  storyScenes?: ConvertLayoutInput['storyScenes'];
  receiptEvidencePath?: ConvertLayoutInput['activeStoryPath'];
  traceHop?: ConvertLayoutInput['traceHop'];
  readingRouteLabel?: string;
  onDispatchIntent?: (intent: CanvasAiIntent) => Promise<boolean>;
  /** One camera target per completed agent turn, independent of selection. */
  frameRequest?: CanvasFrameRequest;
  onScopeChange?: (contextId: string | null) => void;
  onSelectNode: CanvasInteraction['onSelectNode'];
  onSelectEdge: CanvasInteraction['onSelectEdge'];
  /** Reveal an authored edge before centering it, including folded contexts. */
  onClearSelection: () => void;
}

export type CanvasViewTransform = Viewport;

export type CanvasFocusRequest = {
  token: number;
  /** Centre within the unobscured canvas when the dock is open. */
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

/** What the background is drawn as. `none` leaves the model on plain paper. */
export type CanvasGridStyle = 'dots' | 'lines' | 'none';

/** What the floating island needs from the viewport it floats over. */
export interface CanvasHudControls {
  zoom: number;
  zoomIn: () => void;
  zoomOut: () => void;
  /** 1:1 at the centre of the stage. */
  resetZoom: () => void;
  fitToContent: () => void;
  /** The paper the model sits on, switched from the island. */
  grid: CanvasGridStyle;
  onGridChange: (grid: CanvasGridStyle) => void;
  /** True while the radar thumbnail is expanded. */
  minimapOpen: boolean;
  onToggleMinimap: () => void;
}

// Right-button panning must be listed explicitly; `true` does not enable it.
const PAN_MOUSE_BUTTONS = [0, 1, 2];
const noop = () => undefined;

const EDGE_TYPES = {
  fulfillmentEdge: FulfillmentEdge,
} satisfies EdgeTypes;

/**
 * The canvas, delegated.
 *
 * `evidence-canvas-interaction` still decides everything a modeler would call
 * the drawing: which Contexts exist, where a card sits, how a route turns. This
 * component only owns the viewport — pan, zoom, fit and the floating
 * furniture — which is the part React Flow has spent years making feel right on
 * a trackpad.
 *
 * The world coordinates are unchanged between the two, which is what makes the
 * delegation cheap: a node's position is the box the layout placed, and an edge
 * is the polyline the router returned.
 */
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
  layout: modelLayout,
  document,
  viewMode,
  selection,
  inquiryPreview,
  flowHighlight = null,
  playback,
  visible = true,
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
  scope: contextScope = null,
  selectedScope = null,
  scopeGroups = modelLayout.contextGroups,
  onScopeChange,
  suspendFlowShortcuts = false,
  companionFlowControls = false,
  companionSchema = false,
  selectStoryOnActivate = companionFlowControls,
  storyRange = 'story',
  storySummaries,
  storyScenes,
  receiptEvidencePath,
  traceHop,
  readingRouteLabel,
  frameRequest,
  onSelectNode,
  onSelectEdge,
  onClearSelection,
}: CanvasViewportProps) => {
  const {
    activeStoryPath,
    stepScope,
    focusedReceiptPath,
    sourceHop,
    reading,
    layout,
    scope,
    showReadingToggle,
    toggleReading,
  } = useCanvasViewportReading({
    modelLayout,
    graph,
    contextScope,
    flowHighlight,
    activeFlowStep,
    companionFlowControls,
    storyRange,
    receiptEvidencePath,
    traceHop,
  });
  const canvasVisible = visible && !domainFocus;
  const cameraMode = playback?.cameraMode ?? 'auto';
  const viewport = useReactFlow<CanvasFlowNode, CanvasFlowEdge>();
  const canvasRef = useRef<HTMLDivElement>(null);
  const overviewToolbarRef = useRef<HTMLDivElement>(null);
  const controls = useCanvasViewportControls();

  // Register fold focus restoration and inspection cleanup before camera effects.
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
  const storyPath = focusedReceiptPath ?? activeStoryPath;
  const { nodes, edges, liveChain } = useCanvasViewportScene({
    layout,
    graph,
    projection,
    selection,
    flowHighlight,
    activeFlowStep: activeFlowStep ?? previewFlowStep,
    activeStoryPath: companionFlowControls && !reading ? storyPath : null,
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
      reading,
      stepScope,
      contextScope,
      scope,
      storyPath,
      sourceHopId: sourceHop?.entityId,
      flowHighlight,
      activeFlowStep,
      storyRange,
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
    reading,
    readingRouteLabel,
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
        '@container/canvas relative h-full w-full min-h-0 min-w-0 flex-1 overflow-hidden',
        viewMode === 'standard' ? 'bg-canvas-dev-bg' : 'bg-background',
      )}
      data-region="canvas-viewport"
      data-canvas-mode={viewMode}
      data-live-chain={liveChain}
      data-flow-id={flowHighlight?.storyId}
      data-story-range={
        companionFlowControls ? (stepScope ? 'step' : 'story') : undefined
      }
      data-reading-step={reading ? (activeFlowStep ?? undefined) : undefined}
      data-receipt-evidence={!!focusedReceiptPath || undefined}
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
            edgesFocusable={false}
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

            {reading && (
              <ViewportPortal>
                <ReadingStepNeighbors
                  neighbors={reading.neighbors}
                  onSelect={onSelectFlowStep}
                />
              </ViewportPortal>
            )}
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
              readingReceiptId={reading?.receiptId}
              canvasVisible={canvasVisible}
              inquiryPreview={inquiryPreview}
              overlay={overlay}
              diagnostics={diagnostics}
              onOpenIssues={onOpenIssues}
            />
            {controls.minimapOpen && <CanvasViewportRadar />}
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

      {!domainFocus && !reading && (
        <CanvasViewportOverview
          compact={viewportWidth < 680}
          scopeGroups={scopeGroups}
          selectedScope={scope?.contextId ?? selectedScope}
          onScopeChange={onScopeChange}
          viewMode={viewMode}
          overviewActions={storyRange === 'story' ? overviewActions : undefined}
          overviewToolbarRef={overviewToolbarRef}
          getViewport={viewport.getViewport}
        />
      )}
      {!domainFocus && showReadingToggle && (
        <CanvasViewportReadingToggle
          reading={!!reading}
          onToggle={toggleReading}
        />
      )}
      {!domainFocus && hud && (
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
