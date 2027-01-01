import {
  Button,
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTrigger,
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
} from '@evidence/desktop-ui-kit';
import {
  nextCardinality,
  cardinalityLabel,
  roleificationIntent,
} from '@evidence/desktop-contracts/canvas';
import { diagnosticColor } from './diagnosticColor';
import { useRef } from 'react';
import { EdgeLabelRenderer, useStore, type EdgeProps } from '@xyflow/react';

import { useCanvasInteraction } from './CanvasInteractionContext';
import { useCanvasChainPresentation } from './CanvasChainPresentation';
import type { Point } from '@evidence/canvas-interaction';
import {
  EDGE_STYLES,
  FLOW_HIGHLIGHT_STYLES,
  flowStrokeDasharray,
} from './colors';
import {
  cardinalityChipPositions,
  longestSegmentMidpoint,
  pointOnRoute,
} from './edgeLabels';
import { FlowSequenceBadge } from './FlowSequenceBadge';
import {
  CanvasGraphButton,
  CanvasGraphStyledButton,
  routeInCanvas,
} from './canvasTabOrder';
import { EdgeChangeHalo, OVERLAY_COLOR, OVERLAY_LABEL } from './canvasOverlay';
import type { FulfillmentFlowEdge } from './useReactFlowAdapter';

export const FulfillmentEdge = ({ data }: EdgeProps<FulfillmentFlowEdge>) => {
  const {
    onHoverEdge,
    flowActive,
    isPlaying,
    onSelectEdge,
    selectStoryOnActivate,
    onSelectFlowStep,
    onQuickMutate,
    onDispatchIntent,
    viewMode,
    graph,
    edgeOrigins,
    onRevealCollapsedNode,
  } = useCanvasInteraction();
  const { focusStep, focusedStep } = useCanvasChainPresentation();
  const traceLocating = useRef(false);
  const sideLink =
    data?.onEvidencePath && data.activeVisit
      ? undefined
      : data?.flowOverlay?.participantLink;
  const strokeWidth =
    data?.selected && !flowActive
      ? 3.5
      : sideLink
        ? 1.5
        : data?.highlighted || data?.hovered
          ? EDGE_STYLES.activeWidth
          : EDGE_STYLES.width;
  const routeVisible = useStore(
    ({ transform, width, height }) =>
      !!data &&
      !data.chain &&
      !data.outOfScope &&
      routeInCanvas(
        data.edge.points,
        transform,
        width,
        height,
        strokeWidth / (data.flowOverlay ? 2 * transform[2] : 2),
      ),
  );

  if (data === undefined) return null;
  if (data.chain) {
    const { available, breach, stepRef, target, label } = data.chain;
    const points = data.edge.points.map(({ x, y }) => `${x},${y}`).join(' ');
    const center = longestSegmentMidpoint(data.edge.points);
    const stroke = breach
      ? 'var(--color-warning)'
      : available
        ? 'var(--color-dev-accent)'
        : 'var(--color-border-strong)';
    return (
      <g data-live-chain-edge={available ? 'available' : 'locked'}>
        <polyline
          points={points}
          fill="none"
          stroke={stroke}
          strokeWidth={2}
          strokeDasharray={breach || !available ? '5 4' : undefined}
        />
        {available && focusedStep === stepRef && (
          <polyline
            aria-hidden="true"
            points={points}
            fill="none"
            stroke="var(--color-surface)"
            strokeWidth={1.5}
            strokeDasharray="3 17"
            className="pointer-events-none hidden motion-safe:block motion-safe:animate-flow-travel"
          />
        )}
        <EndArrow points={data.edge.points} color={stroke} />
        {center && available && (
          <EdgeLabelRenderer>
            <CanvasGraphButton
              type="button"
              className="nopan nodrag pointer-events-auto absolute z-[7] rounded-full border bg-surface px-2 py-0.5 font-mono text-[10px] font-semibold focus-visible:outline-2"
              style={{
                borderColor: stroke,
                color: stroke,
                transform: `translate(-50%, -50%) translate(${center.x}px, ${center.y}px)`,
              }}
              onClick={(event) => {
                event.stopPropagation();
                focusStep(stepRef, target);
              }}
            >
              {breach ? 'breachBranch · ' : ''}
              {label}
            </CanvasGraphButton>
          </EdgeLabelRenderer>
        )}
      </g>
    );
  }

  const {
    edge,
    label,
    hiddenLabels,
    cardinality,
    hovered,
    dimmed,
    outOfScope,
    hoverRole,
    diagnosticSeverity,
    flowOverlay,
    stepMuted,
    activeVisit,
    onEvidencePath,
    reviewChange,
  } = data;

  const midpoint = pointOnRoute(edge.points, 0.5);
  const trace =
    !outOfScope && onRevealCollapsedNode
      ? edgeOrigins?.get(edge.relationshipId)
      : undefined;
  const tracePoint = trace && (longestSegmentMidpoint(edge.points) ?? midpoint);
  const direction = activeVisit ?? flowOverlay;
  const contextLink = sideLink === 'context_link';
  const progress = flowOverlay?.progressState;
  const activeSegment =
    !sideLink && (onEvidencePath ?? (!!flowOverlay && !stepMuted));
  const route = direction?.reversed ? [...edge.points].reverse() : edge.points;
  const points = edge.points.map((point) => `${point.x},${point.y}`).join(' ');
  const badgePoint = flowOverlay?.badges.length
    ? longestSegmentMidpoint(edge.points)
    : undefined;
  const badgeBounds =
    badgePoint && flowOverlay
      ? {
          center: badgePoint,
          halfWidth: 4 + 10 * flowOverlay.badges.length,
          halfHeight: 12,
          inverseZoom: true,
        }
      : undefined;
  const backgroundStroke =
    edge.kind === 'signs'
      ? EDGE_STYLES.signs
      : viewMode === 'standard' && !data.selected && !hovered
        ? EDGE_STYLES.engineeringStroke
        : EDGE_STYLES.stroke;
  const stroke =
    data.selected && !flowActive
      ? 'var(--color-primary)'
      : sideLink
        ? contextLink
          ? EDGE_STYLES.stroke
          : EDGE_STYLES.plays_role
        : progress === 'blocked'
          ? FLOW_HIGHLIGHT_STYLES.frozenStroke
          : direction
            ? FLOW_HIGHLIGHT_STYLES[direction.role]
            : onEvidencePath
              ? FLOW_HIGHLIGHT_STYLES.primary
              : hoverRole
                ? EDGE_STYLES[hoverRole]
                : edge.kind === 'role_refs'
                  ? EDGE_STYLES.role_refs
                  : backgroundStroke;
  const opacity =
    outOfScope || (flowActive && dimmed)
      ? FLOW_HIGHLIGHT_STYLES.dimOpacity
      : onEvidencePath === false && stepMuted && progress !== 'blocked'
        ? FLOW_HIGHLIGHT_STYLES.flowStepDimOpacity
        : sideLink
          ? contextLink
            ? FLOW_HIGHLIGHT_STYLES.actorMember
            : 1
          : onEvidencePath && progress !== 'blocked'
            ? 1
            : progress
              ? FLOW_HIGHLIGHT_STYLES[progress]
              : stepMuted
                ? FLOW_HIGHLIGHT_STYLES.flowStepDimOpacity
                : dimmed && !hovered
                  ? 0.16
                  : 1;
  const interactive = !outOfScope;
  const paintedStroke = reviewChange ? OVERLAY_COLOR[reviewChange] : stroke;
  const selectable = interactive && data.modeled;
  let step: number | undefined;
  if (selectStoryOnActivate) {
    if (activeVisit && activeVisit.progressState !== 'blocked') {
      step = activeVisit.sequence;
    } else {
      for (const badge of flowOverlay?.badges ?? []) {
        if (badge.progressState === 'blocked') continue;
        if (step !== undefined) {
          step = undefined;
          break;
        }
        step = badge.sequence;
      }
    }
  }
  const clickableStep = interactive ? step : undefined;
  const pathClickable = clickableStep !== undefined;
  const actionable = selectable || pathClickable;
  const quick = selectable ? onQuickMutate : undefined;
  const editableCardinality =
    !!quick && data.canSetCardinality && viewMode !== 'simplified';
  const showUnset = editableCardinality && data.selected;
  const cardinalityPoints =
    viewMode === 'standard' &&
    (cardinality.source || cardinality.target || showUnset)
      ? cardinalityChipPositions(
          edge.points,
          showUnset || !!(cardinality.source && cardinality.target),
        )
      : null;
  const select = () => onSelectEdge(edge.relationshipId);
  const activate = () => {
    if (clickableStep !== undefined) onSelectFlowStep(clickableStep);
    if (selectable) select();
  };
  const cycle = (end: 'source' | 'target') =>
    quick?.updateCardinality({
      relationshipId: edge.relationshipId,
      end,
      cardinality: nextCardinality(
        end === 'source'
          ? modelEdge?.sourceCardinality
          : modelEdge?.targetCardinality,
      ),
    });
  const modelEdge = graph.getRelationship(edge.relationshipId);
  const line = (
    <g
      data-selected={data.selected || undefined}
      data-edge-id={edge.relationshipId}
      data-edge-kind={edge.kind}
      data-hover-role={hoverRole ?? undefined}
      data-flow-role={direction?.role}
      data-flow-progress={progress}
      data-evidence-path={onEvidencePath || undefined}
      data-participant-link={sideLink}
      opacity={
        reviewChange || (flowActive && data.selected && interactive)
          ? 1
          : opacity
      }
      tabIndex={
        actionable || (interactive && hiddenLabels)
          ? routeVisible
            ? 0
            : -1
          : undefined
      }
      role={actionable ? 'button' : undefined}
      aria-pressed={selectable ? data.selected : undefined}
      aria-label={
        hiddenLabels
          ? `${label}：${hiddenLabels.join('、')}`
          : selectable
            ? `选择关系：${label}`
            : pathClickable
              ? `前往故事步骤 ${step}：${label}`
              : label
      }
      className="group/relationship outline-none focus-visible:opacity-100"
      onClick={
        actionable
          ? (event) => {
              event.stopPropagation();
              event.currentTarget.focus({ preventScroll: true });
              activate();
            }
          : undefined
      }
      onKeyDown={
        actionable
          ? (event) => {
              if (
                event.target === event.currentTarget &&
                (event.key === 'Enter' || event.key === ' ')
              ) {
                event.preventDefault();
                activate();
              }
            }
          : undefined
      }
      onMouseEnter={() => interactive && onHoverEdge(edge.relationshipId)}
      onMouseLeave={() => interactive && onHoverEdge(null)}
      onFocus={() => interactive && onHoverEdge(edge.relationshipId)}
      onBlur={() => onHoverEdge(null)}
    >
      <title>
        {[
          label,
          ...(hiddenLabels ?? []),
          ...(reviewChange ? [OVERLAY_LABEL[reviewChange]] : []),
        ].join(' · ')}
      </title>
      {actionable && (
        <polyline
          points={points}
          fill="none"
          stroke="transparent"
          strokeWidth={14}
          vectorEffect="non-scaling-stroke"
          pointerEvents="stroke"
          data-edge-hit={edge.relationshipId}
        />
      )}
      {data.selected && (
        <polyline
          points={points}
          fill="none"
          stroke="var(--color-primary)"
          strokeWidth={8}
          opacity={0.22}
          vectorEffect={flowActive ? 'non-scaling-stroke' : undefined}
          pointerEvents="none"
        />
      )}
      {diagnosticSeverity === null ? null : (
        <polyline
          points={points}
          fill="none"
          stroke={diagnosticColor(diagnosticSeverity)}
          strokeWidth={6}
          opacity={0.35}
          data-edge-diagnostic={edge.relationshipId}
        />
      )}
      {activeSegment && (
        <polyline
          aria-hidden="true"
          pointerEvents="none"
          points={points}
          fill="none"
          stroke="white"
          strokeWidth={FLOW_HIGHLIGHT_STYLES.haloWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      )}
      {reviewChange && (
        <EdgeChangeHalo
          id={edge.relationshipId}
          change={reviewChange}
          path={`M ${points}`}
        />
      )}
      <polyline
        points={points}
        fill="none"
        stroke={paintedStroke}
        vectorEffect={flowOverlay ? 'non-scaling-stroke' : undefined}
        strokeWidth={strokeWidth}
        strokeDasharray={
          sideLink
            ? EDGE_STYLES.dashed
            : progress === 'blocked'
              ? FLOW_HIGHLIGHT_STYLES.frozenDash
              : flowOverlay?.draft ||
                  (activeVisit?.acceptanceStatus &&
                    activeVisit.acceptanceStatus !== 'compiled')
                ? EDGE_STYLES.dashed
                : activeVisit?.acceptanceStatus === 'compiled'
                  ? undefined
                  : progress === 'upcoming'
                    ? EDGE_STYLES.dashed
                    : progress === 'completed'
                      ? undefined
                      : direction
                        ? flowStrokeDasharray(direction.role)
                        : edge.dashed
                          ? EDGE_STYLES.dashed
                          : undefined
        }
        style={{
          pointerEvents: interactive ? 'stroke' : 'none',
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }}
        className="group-focus-visible/relationship:stroke-primary group-focus-visible/relationship:[stroke-dasharray:none] group-focus-visible/relationship:[stroke-width:4px] group-focus-visible/relationship:[vector-effect:non-scaling-stroke] forced-colors:group-focus-visible/relationship:[forced-color-adjust:none] forced-colors:group-focus-visible/relationship:[stroke:Highlight]"
        data-edge-line={edge.relationshipId}
      />
      {activeSegment && activeVisit && progress === 'active' && (
        <polyline
          aria-hidden="true"
          points={
            direction?.reversed
              ? route.map(({ x, y }) => `${x},${y}`).join(' ')
              : points
          }
          fill="none"
          stroke="white"
          strokeWidth={1.25}
          vectorEffect="non-scaling-stroke"
          strokeDasharray="3 17"
          strokeLinecap="round"
          opacity={direction?.role === 'shared' ? 0.5 : undefined}
          className="pointer-events-none hidden motion-safe:block motion-safe:animate-flow-travel"
          style={{
            animationIterationCount: isPlaying ? undefined : 1,
          }}
        />
      )}
      {(flowOverlay || edge.arrow) && (
        <EndArrow points={route} color={paintedStroke} />
      )}
      {!data.outOfScope && flowOverlay && badgePoint && (
        <EdgeLabelRenderer>
          <div
            className="absolute z-[6]"
            style={{
              opacity,
              transform: `translate(-50%, -50%) translate(${badgePoint.x}px, ${badgePoint.y}px)`,
            }}
          >
            <FlowSequenceBadge
              steps={flowOverlay.badges}
              color={stroke}
              collapsedContextIds={flowOverlay.collapsedContextIds}
            />
          </div>
        </EdgeLabelRenderer>
      )}
      {cardinalityPoints &&
        (['source', 'target'] as const).map((end) => {
          const value = cardinality[end];
          if (!value && !showUnset) return null;
          return (
            <CardinalityChip
              key={end}
              relationshipId={edge.relationshipId}
              end={end}
              text={value ? cardinalityLabel(value) : '+ 基数'}
              onCycle={
                editableCardinality
                  ? () => {
                      select();
                      cycle(end);
                    }
                  : undefined
              }
              point={cardinalityPoints[end]}
              badge={badgeBounds}
            />
          );
        })}
      {trace && tracePoint && onRevealCollapsedNode ? (
        <EdgeLabelRenderer>
          <Popover>
            <PopoverTrigger asChild>
              <CanvasGraphStyledButton
                type="button"
                size="xs"
                variant="outline"
                data-canvas-control=""
                className="nopan nodrag pointer-events-auto absolute z-[7] h-5 max-w-48 rounded-full bg-surface px-2 text-[10px] shadow-sm"
                style={{
                  opacity: hovered ? 1 : opacity,
                  transform: `translate(-50%, -50%) translate(${tracePoint.x}px, ${tracePoint.y - (badgePoint ? 20 : 0)}px)`,
                }}
                aria-label={`追溯：${label}`}
                onClick={(event) => event.stopPropagation()}
              >
                <span className="truncate">{label}</span>
              </CanvasGraphStyledButton>
            </PopoverTrigger>
            <PopoverContent
              aria-label={`追溯：${label}`}
              data-canvas-control=""
              className="w-60 space-y-2 p-2 text-xs"
              onCloseAutoFocus={(event) => {
                if (traceLocating.current) event.preventDefault();
                traceLocating.current = false;
              }}
            >
              <p className="px-2 font-semibold">{label}</p>
              <ul
                aria-label="已收起的关联对象"
                className="max-h-56 space-y-1 overflow-auto"
              >
                {trace.hiddenEntityRefs.map((id) => (
                  <li key={id}>
                    <PopoverClose asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="h-auto w-full justify-start whitespace-normal text-left"
                        onClick={(event) => {
                          event.stopPropagation();
                          traceLocating.current = true;
                          onRevealCollapsedNode(id);
                        }}
                      >
                        展开并定位：{graph.getEntity(id)?.label ?? id}
                      </Button>
                    </PopoverClose>
                  </li>
                ))}
              </ul>
            </PopoverContent>
          </Popover>
        </EdgeLabelRenderer>
      ) : (hovered || (flowActive && data.selected)) && hiddenLabels ? (
        <EdgeLabelRenderer>
          <div
            className="pointer-events-none absolute max-w-72 rounded border border-border bg-surface p-2 text-xs text-secondary-foreground shadow-sm"
            style={{
              transform: `translate(-50%, -100%) translate(${midpoint.x}px, ${midpoint.y - 8}px)`,
            }}
          >
            {edge.kind === 'signs' && <p>{label}</p>}
            <ul aria-label="已收起的关联对象">
              {hiddenLabels.map((name, index) => (
                <li key={index}>{name}</li>
              ))}
            </ul>
          </div>
        </EdgeLabelRenderer>
      ) : hovered ? (
        <g
          transform={`translate(${midpoint.x}, ${midpoint.y - 28})`}
          data-responsibility-popover=""
          style={{ pointerEvents: 'none' }}
        >
          <rect
            x={-130}
            y={-13}
            width={260}
            height={26}
            rx={5}
            fill="white"
            stroke={stroke}
          />
          <text y={3} fontSize={9} textAnchor="middle" fill={stroke}>
            {label.length > 36 ? `${label.slice(0, 35)}…` : label}
          </text>
        </g>
      ) : null}
    </g>
  );
  if (!selectable || !modelEdge) return line;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild onContextMenu={select}>
        {line}
      </ContextMenuTrigger>
      <ContextMenuContent
        aria-label={`${label}的操作`}
        data-evidence-capture-hide=""
      >
        <ContextMenuGroup>
          <ContextMenuItem onSelect={select}>选择关系</ContextMenuItem>
          {viewMode !== 'simplified' &&
            data.canSetCardinality &&
            (['source', 'target'] as const).map((end) => (
              <ContextMenuItem
                key={end}
                disabled={!quick}
                onSelect={() => cycle(end)}
              >
                {end === 'source' ? '切换起点基数' : '切换终点基数'}
              </ContextMenuItem>
            ))}
          {viewMode !== 'simplified' && data.canRoleify && (
            <ContextMenuItem
              disabled={!onDispatchIntent}
              onSelect={() =>
                void onDispatchIntent?.({
                  focus: { kind: 'relationship', edgeId: modelEdge.id },
                  prompt: roleificationIntent.prompt,
                })
              }
            >
              AI {roleificationIntent.label}
            </ContextMenuItem>
          )}
        </ContextMenuGroup>
        <ContextMenuGroup className="mt-1 border-t border-border pt-1">
          <ContextMenuItem
            disabled={!quick}
            onSelect={() =>
              quick?.deleteSelection({
                kind: 'relationship',
                edgeId: modelEdge.id,
              })
            }
          >
            删除关系
          </ContextMenuItem>
        </ContextMenuGroup>
      </ContextMenuContent>
    </ContextMenu>
  );
};

const CardinalityChip = ({
  relationshipId,
  end,
  text,
  point,
  badge,
  onCycle,
}: {
  relationshipId: string;
  end: 'source' | 'target';
  text: string;
  point: Point;
  badge?: {
    center: Point;
    halfWidth: number;
    halfHeight: number;
    inverseZoom?: boolean;
  };
  onCycle?: () => void;
}) => {
  const width = Math.max(30, text.length * 6 + 10);
  const zoom = useStore((state) =>
    badge?.inverseZoom ? state.transform[2] : 1,
  );
  const clearance = 8 + (badge?.halfHeight ?? 0) / zoom;
  const overlapsBadge =
    badge &&
    Math.abs(point.x - badge.center.x) < width / 2 + badge.halfWidth / zoom &&
    Math.abs(point.y - badge.center.y) < clearance;
  const y = overlapsBadge
    ? badge.center.y + (end === 'source' ? -clearance : clearance)
    : point.y;

  if (onCycle)
    return (
      <EdgeLabelRenderer>
        <CanvasGraphButton
          type="button"
          data-cardinality-edge={relationshipId}
          data-cardinality-end={end}
          aria-label={`切换${end === 'source' ? '起点' : '终点'}基数：${text}`}
          className="nodrag nopan pointer-events-auto absolute z-[6] rounded border border-border bg-surface/95 px-1 font-mono text-[9px] text-secondary-foreground shadow-xs hover:border-primary focus-visible:outline-2 focus-visible:outline-primary"
          style={{
            transform: `translate(-50%, -50%) translate(${point.x}px, ${y}px)`,
          }}
          onClick={(event) => {
            event.stopPropagation();
            onCycle();
          }}
        >
          {text}
        </CanvasGraphButton>
      </EdgeLabelRenderer>
    );
  return (
    <g
      data-cardinality-edge={relationshipId}
      data-cardinality-end={end}
      transform={`translate(${point.x}, ${y})`}
      style={{ pointerEvents: 'none' }}
    >
      <title>{`${end === 'source' ? '起点数量' : '终点数量'}：${text}`}</title>
      <rect
        x={-width / 2}
        y={-8}
        width={width}
        height={16}
        rx={3}
        className="drop-shadow-xs"
        fill="var(--color-surface)"
        fillOpacity={0.95}
        stroke="var(--color-border-strong)"
        strokeWidth={0.8}
      />
      <text
        y={3}
        fontSize={9}
        fontFamily="monospace"
        textAnchor="middle"
        fill="var(--color-secondary-foreground)"
      >
        {text}
      </text>
    </g>
  );
};

const EndArrow = ({
  points,
  color,
}: {
  points: readonly { x: number; y: number }[];
  color: string;
}) => {
  const tip = points[points.length - 1];
  const previous = points[points.length - 2];

  if (tip === undefined || previous === undefined) return null;

  const angle =
    (Math.atan2(tip.y - previous.y, tip.x - previous.x) * 180) / Math.PI;

  return (
    <g
      fill={color}
      transform={`translate(${tip.x}, ${tip.y}) rotate(${angle})`}
      style={{ pointerEvents: 'none' }}
      data-edge-arrow=""
    >
      <path
        d="M 0 0 L -8 4 L -8 -4 z"
        style={{ scale: 'var(--flow-inverse-zoom, 1)' }}
      />
    </g>
  );
};
