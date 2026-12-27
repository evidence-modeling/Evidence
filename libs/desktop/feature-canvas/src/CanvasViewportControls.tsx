import { useId, useState, type ReactNode, type RefObject } from 'react';
import { Background, BackgroundVariant, MiniMap } from '@xyflow/react';
import { Button } from '@evidence/desktop-ui-kit';
import type {
  CanvasContext,
  CanvasViewMode,
} from '@evidence/canvas-interaction';

import type {
  CanvasGridStyle,
  CanvasHudControls,
  CanvasViewTransform,
} from './CanvasViewport';
import { CanvasScopeLegendPill } from './CanvasScopeLegendPill';
import { getNodeStrategy } from './nodes';

export interface CanvasOverviewActions {
  collapseAll?: () => void;
  expandAll?: () => void;
  focusContract?: (viewport: CanvasViewTransform) => void;
  returnToOverview?: () => void;
}

export function useCanvasViewportControls() {
  const [grid, setGrid] = useState<CanvasGridStyle>('dots');
  // The radar is collapsed until asked for: a minimap over a 40-node board is
  // furniture, and furniture should not take the corner by default.
  const [minimapOpen, setMinimapOpen] = useState(false);
  return {
    grid,
    onGridChange: setGrid,
    minimapOpen,
    onToggleMinimap: () => setMinimapOpen((current) => !current),
  };
}

export function CanvasViewportPaper({
  viewMode,
  grid,
  companionFlowControls,
}: {
  viewMode: CanvasViewMode;
  grid: CanvasGridStyle;
  companionFlowControls: boolean;
}) {
  const paperId = useId();
  return (
    <>
      {grid === 'none' ? null : (
        <Background
          id={`${paperId}-paper`}
          variant={
            grid === 'lines' ? BackgroundVariant.Lines : BackgroundVariant.Dots
          }
          gap={grid === 'lines' ? 96 : companionFlowControls ? 16 : 18}
          size={companionFlowControls ? 1.5 : 1}
          color={
            viewMode === 'standard'
              ? 'var(--color-canvas-dev-grid)'
              : 'color-mix(in srgb, var(--color-border-strong) 75%, transparent)'
          }
        />
      )}
      {viewMode === 'standard' && grid === 'lines' && (
        <Background
          id={`${paperId}-blueprint`}
          variant={BackgroundVariant.Dots}
          gap={18}
          size={1}
          color="color-mix(in srgb, var(--color-canvas-dev-grid) 55%, transparent)"
        />
      )}
    </>
  );
}

export function CanvasViewportRadar() {
  // Colour the thumbnail like the model so readers don't need a second legend.
  return (
    <MiniMap
      pannable
      zoomable
      position="top-right"
      ariaLabel="画布缩略图"
      style={{ width: 176, height: 120, marginTop: 48 }}
      nodeColor={(node) =>
        getNodeStrategy(node.type)?.presentation.minimapColor(node) ??
        'var(--color-border-strong)'
      }
      nodeStrokeWidth={2}
      maskColor="color-mix(in srgb, var(--color-background) 72%, transparent)"
    />
  );
}

interface CanvasViewportOverviewProps {
  compact: boolean;
  scopeGroups: readonly CanvasContext[];
  selectedScope: string | null;
  onScopeChange?: (id: string | null) => void;
  viewMode: CanvasViewMode;
  overviewActions?: CanvasOverviewActions;
  overviewToolbarRef: RefObject<HTMLDivElement | null>;
  getViewport: () => CanvasViewTransform;
}

export function CanvasViewportOverview({
  compact,
  scopeGroups,
  selectedScope,
  onScopeChange,
  viewMode,
  overviewActions,
  overviewToolbarRef,
  getViewport,
}: CanvasViewportOverviewProps) {
  return (
    <div className="pointer-events-none absolute inset-x-4 top-4 z-30 flex flex-wrap items-start justify-between gap-2">
      <CanvasScopeLegendPill
        compact={compact}
        contextGroups={scopeGroups}
        selectedScope={selectedScope}
        onScopeChange={onScopeChange}
        viewMode={viewMode}
      />
      {overviewActions && (
        <div
          ref={overviewToolbarRef}
          role="group"
          aria-label="全局四色图"
          data-canvas-control=""
          className="pointer-events-auto flex max-w-full flex-wrap gap-0.5 rounded-xl border border-border bg-surface/95 p-0.5 shadow-sm"
        >
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={!overviewActions.collapseAll}
            onClick={overviewActions.collapseAll}
          >
            全部收起
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={!overviewActions.expandAll}
            onClick={overviewActions.expandAll}
          >
            全部展开
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={!overviewActions.focusContract}
            onClick={() => overviewActions.focusContract?.(getViewport())}
          >
            聚焦当前合同
          </Button>
          {overviewActions.returnToOverview && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={overviewActions.returnToOverview}
            >
              返回
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export function CanvasViewportReadingToggle({
  reading,
  onToggle,
}: {
  reading: boolean;
  onToggle: () => void;
}) {
  return (
    <Button
      size="xs"
      variant="ghost"
      data-canvas-control=""
      className="absolute bottom-5 left-2 z-40 bg-background text-muted-foreground"
      onClick={onToggle}
    >
      {reading ? '关联对象' : '返回简图'}
    </Button>
  );
}

export function CanvasViewportHud({
  hud,
  zoom,
  runHudCommand,
  grid,
  onGridChange,
  minimapOpen,
  onToggleMinimap,
}: Pick<
  CanvasHudControls,
  'zoom' | 'grid' | 'onGridChange' | 'minimapOpen' | 'onToggleMinimap'
> & {
  hud: (controls: CanvasHudControls) => ReactNode;
  runHudCommand: (command: 'in' | 'out' | 'reset' | 'fit') => void;
}) {
  return (
    <div
      data-canvas-control=""
      data-evidence-capture-hide=""
      className="pointer-events-none absolute inset-x-2 bottom-[18px] z-40 flex justify-center"
    >
      {hud({
        zoom,
        zoomIn: () => runHudCommand('in'),
        zoomOut: () => runHudCommand('out'),
        resetZoom: () => runHudCommand('reset'),
        fitToContent: () => runHudCommand('fit'),
        grid,
        onGridChange,
        minimapOpen,
        onToggleMinimap,
      })}
    </div>
  );
}
