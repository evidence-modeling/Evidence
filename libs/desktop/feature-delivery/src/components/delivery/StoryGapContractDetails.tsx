import { useState, type Ref } from 'react';
import type { DeliveryOccurrenceIndex } from '@evidence/acceptance-compiler';
import { uniqueMatch } from '@evidence/model-core';
import type { ChainStepOpenIntent } from '@evidence/desktop-contracts/chainDebug';
import type {
  DocumentationOperation,
  LiveDeliveryPreview,
  DeliveryReviewRoute,
} from '@evidence/desktop-contracts/delivery';
import type { EditorClient } from '@evidence/model-session/view';
import type { DomainModelDocument } from '@evidence/schema';
import { Button } from '@evidence/desktop-ui-kit';
import type { DeliveryHubController } from '../../state/useDeliveryHub';
import type { AcceptanceReceipts } from '../../model/acceptanceReceipts';
import type { FlowReviewTree } from '../../model/buildFlowReviewTree';
import { type DeliveryConceptLookup } from '../../model/conceptNavigation';
import type {
  ContractBrowseMode,
  ContractBrowseView,
  ContractRow,
  DeliveryOpenTarget,
} from '../../model/contractBrowser';
import type { StoryGapBrowserSelection } from './useStoryGapBrowser';
import type { StoryGapContractTarget } from './storyGapContractTarget';
import { StoryGapContractSource } from './StoryGapContractSource';
import { RouteContractInspector } from './RouteContractInspector';
import { ImplementationContextPanel } from './ImplementationContextPanel';
import { RouteEvidencePane } from './RouteEvidencePane';
import { NegativeCaseEvidence } from './RouteNegativeChecks';

function OpenDocumentationButton({ open }: { open: () => Promise<void> }) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <div>
      <Button
        variant="outline"
        size="xs"
        disabled={opening}
        onClick={async () => {
          setOpening(true);
          setError(undefined);
          try {
            await open();
          } catch (error) {
            setError(error instanceof Error ? error.message : String(error));
          } finally {
            setOpening(false);
          }
        }}
      >
        打开已发布 API 文档
      </Button>
      {error && (
        <p role="alert" className="mt-1 text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function RouteCallHeader({
  route,
  call,
  routeCalls,
  select,
}: {
  route: DeliveryReviewRoute;
  call?: ContractRow;
  routeCalls: readonly ContractRow[];
  select: (target: DeliveryOpenTarget) => void;
}) {
  return (
    <header className="space-y-2 px-3.5 pt-3.5 pb-2.5">
      <p className="text-sm font-semibold wrap-anywhere">
        <code>
          {route.method} {route.path}
        </code>
      </p>
      <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-muted-foreground">
        {call?.call && <span>{call.call.step.actorLabel} ·</span>}
        <h2 className="font-medium text-foreground">{route.summary}</h2>
        {routeCalls.length > 0 && <span>· {routeCalls.length} 个调用实例</span>}
      </div>
      {routeCalls.length > 0 && (
        <section aria-label="调用实例">
          <ul className="flex flex-wrap gap-1">
            {routeCalls.map((item) => {
              const { operation, target } = item;
              const title = operation?.flowTitle ?? item.call?.flow.title;
              const scene = operation?.scene
                ? `第 ${operation.sceneNumber} 幕 · `
                : '';
              const label = `${title} · ${scene}第 ${operation?.sequence ?? target.sequence} 步`;
              return (
                <li key={JSON.stringify(target)} className="min-w-0 max-w-full">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-auto min-h-control max-w-full justify-start text-left whitespace-normal wrap-anywhere aria-pressed:font-medium"
                    aria-label={`${label} · ${target.stepRef}`}
                    aria-pressed={item === call}
                    title={target.stepRef}
                    onClick={() => select(target)}
                  >
                    {label}
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </header>
  );
}

export function StoryGapContractDetails({
  analysis,
  document,
  session,
  implementationContext,
  mode,
  view,
  onView,
  select,
  onNavigate,
  detailRef,
  selection,
  target,
  tree,
  occurrences,
  acceptanceReceipts,
  names,
  stale,
  disabled,
  onOpenAcceptance,
  onDebugStep,
  onLocateStory,
  onFocusEntity,
  onViewConcept,
  openDocumentation,
}: {
  analysis: LiveDeliveryPreview;
  document?: DomainModelDocument;
  session?: EditorClient;
  implementationContext?: DeliveryHubController['implementationContext'];
  mode: ContractBrowseMode;
  view: ContractBrowseView;
  onView: (view: ContractBrowseView) => void;
  select: (target: DeliveryOpenTarget) => void;
  onNavigate: (mode: ContractBrowseMode, target: DeliveryOpenTarget) => void;
  detailRef: Ref<HTMLDivElement>;
  selection: Pick<
    StoryGapBrowserSelection,
    'current' | 'concept' | 'invalid' | 'ambiguous'
  >;
  target: StoryGapContractTarget;
  tree: FlowReviewTree;
  occurrences: DeliveryOccurrenceIndex;
  acceptanceReceipts?: AcceptanceReceipts | null;
  names: ReadonlyMap<string, string>;
  stale: boolean;
  disabled: boolean;
  onOpenAcceptance: (storyId: string, target?: DeliveryOpenTarget) => void;
  onDebugStep?: (flowId: string, intent: ChainStepOpenIntent) => void;
  onLocateStory?: (
    flowId: string,
    stepRef?: string,
    fieldName?: string,
  ) => void;
  onFocusEntity?: (ref: string) => void;
  onViewConcept?: (
    focusKey: string,
    ...args: Parameters<DeliveryConceptLookup>
  ) => void;
  openDocumentation?: (target: DocumentationOperation) => Promise<void>;
}) {
  const { current, concept, invalid, ambiguous } = selection;
  const {
    route,
    node,
    routeCalls,
    call,
    sourceLocation,
    lookupLocation,
    routeEntity,
    hasAttribute,
    conceptUnavailable,
    selectedCallMissing,
  } = target;
  const byStory = mode === 'stories';
  const routeMode = mode === 'routes';
  const negative = current?.negative;
  const readiness =
    call &&
    uniqueMatch(
      occurrences.readiness
        .get(call.flow.storyId)
        ?.get(call.location.stepKey)
        ?.filter(
          ({ stepId, stepSequence }) =>
            stepId === call.step.stepId && stepSequence === call.step.sequence,
        ),
    );
  const operation =
    route &&
    analysis.openapi.paths[route.path]?.[
      route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete'
    ];
  const documentationTarget = current?.root
    ? {
        method: 'GET',
        path: '/',
        operationId: analysis.openapi.paths['/']?.get?.operationId,
      }
    : route && !selectedCallMissing
      ? {
          method: route.method,
          path: route.path,
          operationId: operation?.operationId,
        }
      : undefined;
  const detailOperationId = documentationTarget?.operationId;
  const viewRouteConcept =
    route && routeEntity && onViewConcept && !selectedCallMissing
      ? (focusKey: string, attribute?: string) =>
          onViewConcept(focusKey, route.entityRef, attribute, lookupLocation)
      : undefined;
  const negativeKey =
    negative && JSON.stringify([current?.target.routeId, negative.id]);
  const prerequisitesExpanded =
    !!negativeKey && view.prerequisitesCase === negativeKey;
  const onPrerequisitesExpanded = (open: boolean) =>
    onView({ ...view, prerequisitesCase: open ? negativeKey : undefined });
  return (
    <div
      ref={detailRef}
      className={
        byStory
          ? 'min-w-0 divide-y divide-border overflow-hidden border-border bg-surface @min-[44rem]/delivery-main:border-s'
          : 'min-w-0 divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface'
      }
    >
      {(!current || selectedCallMissing) && (
        <div className="space-y-2 p-4 text-muted-foreground">
          <p role={invalid || selectedCallMissing ? 'status' : undefined}>
            {ambiguous
              ? '指定的契约目标有多个匹配项，请重新选择。'
              : invalid && view.selection?.caseId !== undefined
                ? '所选验收用例已失效，请重新选择。'
                : invalid || selectedCallMissing
                  ? '指定的契约目标已失效。'
                  : '没有符合条件的契约条目。'}
          </p>
          {(view.query || view.context || view.storyId || view.selection) && (
            <Button variant="outline" size="xs" onClick={() => onView({})}>
              清除筛选
            </Button>
          )}
        </div>
      )}
      {conceptUnavailable && current && !selectedCallMissing && (
        <p role="status" className="p-4 text-muted-foreground">
          指定的契约字段或对象已失效。
        </p>
      )}
      {current?.root && (
        <section className="space-y-2 p-4">
          <h2 className="font-semibold">发现服务与可用操作</h2>
          <p>GET / · 只读根节点</p>
          <pre className="whitespace-pre-wrap [overflow-wrap:anywhere]">
            {JSON.stringify(analysis.openapi.paths['/']?.get, null, 2)}
          </pre>
        </section>
      )}
      {routeMode && route && (
        <RouteCallHeader
          route={route}
          call={target.instance}
          routeCalls={routeCalls}
          select={select}
        />
      )}
      {current &&
        !selectedCallMissing &&
        (route || call || negative || current.operation) && (
          <StoryGapContractSource
            analysis={analysis}
            current={current}
            call={call}
            operation={operation}
            document={document}
            session={session}
            routeMode={routeMode}
            storyId={view.storyId}
            instance={target.instance}
            names={names}
            occurrences={occurrences}
            acceptanceReceipts={acceptanceReceipts}
            stale={stale}
            disabled={disabled}
            onOpenAcceptance={onOpenAcceptance}
            onDebugStep={onDebugStep}
            onLocateStory={onLocateStory}
            viewRouteConcept={viewRouteConcept}
            hasAttribute={hasAttribute}
          />
        )}
      {openDocumentation && documentationTarget && detailOperationId && (
        <div className="px-4 py-2">
          <OpenDocumentationButton
            key={`${analysis.revision}:${detailOperationId}`}
            open={() =>
              openDocumentation({
                ...documentationTarget,
                operationId: detailOperationId,
              })
            }
          />
        </div>
      )}
      {node &&
        !selectedCallMissing &&
        (negative ||
          call ||
          sourceLocation ||
          node.route.examples.length > 0 ||
          node.diffChanges.length > 0 ||
          node.issues.length > 0 ||
          !analysis.diff) && (
          <RouteEvidencePane
            node={node}
            stale={stale}
            comparable={!!analysis.diff}
            activeStoryId={sourceLocation?.flowId ?? null}
            activeStepId={sourceLocation?.stepKey ?? null}
            compositionStep={call?.step}
            acceptanceStatus={readiness?.status}
            negativeCase={negative}
            exactInstance={!!sourceLocation}
            exampleLabel={view.exampleLabel}
            onExampleChange={(exampleLabel) =>
              onView({ ...view, exampleLabel })
            }
            tab={view.evidenceTab ?? 'examples'}
            onTabChange={(evidenceTab) => onView({ ...view, evidenceTab })}
            prerequisitesExpanded={prerequisitesExpanded}
            onPrerequisitesExpanded={onPrerequisitesExpanded}
          />
        )}
      {node && mode !== 'negative' && !selectedCallMissing && (
        <RouteContractInspector
          implementationContext={
            implementationContext && !stale ? (
              <ImplementationContextPanel
                reader={implementationContext}
                target={
                  sourceLocation
                    ? {
                        flowId: sourceLocation.flowId,
                        occurrenceId: sourceLocation.stepKey,
                      }
                    : { operationId: node.route.operationId }
                }
              />
            ) : undefined
          }
          node={node}
          compact={routeMode}
          step={call?.step}
          tree={tree}
          stale={stale}
          onFocusEntity={onFocusEntity}
          onViewConcept={viewRouteConcept}
          hasAttribute={hasAttribute}
          selectedConcept={conceptUnavailable || stale ? undefined : concept}
          onSelect={(id) => onNavigate('routes', { routeId: id })}
          onSelectStory={(storyId) => onNavigate('stories', { storyId })}
          onSelectNegative={(caseId) =>
            onNavigate('negative', { routeId: node.route.id, caseId })
          }
        />
      )}
      {!node && negative && (
        <div className="p-4">
          <NegativeCaseEvidence
            item={negative}
            stale={stale}
            prerequisitesExpanded={prerequisitesExpanded}
            onPrerequisitesExpanded={onPrerequisitesExpanded}
          />
        </div>
      )}
    </div>
  );
}
