import {
  deliveryCaseSource as caseSource,
  type DeliveryOccurrenceIndex,
  type DeliveryStoryCall,
} from '@evidence/acceptance-compiler';
import { uniqueMatch } from '@evidence/model-core';
import { rootEntries } from '@evidence/api/delivery';
import type { ChainStepOpenIntent } from '@evidence/desktop-contracts/chainDebug';
import type {
  DeliveryReviewRoute,
  LiveDeliveryPreview,
} from '@evidence/desktop-contracts/delivery';
import type { EditorClient } from '@evidence/model-session/view';
import type { DomainModelDocument } from '@evidence/schema';
import { Button } from '@evidence/desktop-ui-kit';
import type { AcceptanceReceipts } from '../../model/acceptanceReceipts';
import { resolveAcceptanceTarget } from '../../model/acceptanceCases';
import { conceptFocusKey } from '../../model/conceptNavigation';
import type {
  ContractRow,
  DeliveryOpenTarget,
} from '../../model/contractBrowser';
import { StoryGapCallFields } from './StoryGapCallFields';
import { ReadStoryRoles } from './ReadStoryRoles';

type StoryGapOperation = LiveDeliveryPreview['openapi']['paths'][string]['get'];

type ReadStory = DomainModelDocument['readStories'][number];

function RouteLinks({
  analysis,
  route,
}: {
  analysis: LiveDeliveryPreview;
  route: DeliveryReviewRoute;
}) {
  const links = analysis.preview.network.edges
    .filter((edge) => edge.targetId === route.id && edge.rel.startsWith('ev:'))
    .map(
      (edge) =>
        [
          edge.rel,
          { href: route.path, title: edge.affordance?.title ?? route.summary },
        ] as const,
    );
  const root =
    analysis.openapi.paths['/']?.get &&
    rootEntries(analysis.reviewRoutes).find(
      (entry) => entry.route.id === route.id,
    );
  if (root) links.push([root.rel, { href: route.path, title: route.summary }]);
  if (!links.length) return null;
  return (
    <details>
      <summary className="cursor-pointer py-1">HAL · 发现链接</summary>
      <pre className="whitespace-pre-wrap wrap-anywhere rounded bg-muted p-2">
        {JSON.stringify({ _links: Object.fromEntries(links) }, null, 2)}
      </pre>
    </details>
  );
}

export function StoryGapContractSource({
  analysis,
  current,
  call,
  operation,
  document,
  session,
  routeMode,
  storyId,
  readStory,
  names,
  occurrences,
  acceptanceReceipts,
  stale,
  disabled,
  onOpenAcceptance,
  onDebugStep,
  onLocateStory,
  viewRouteConcept,
  hasAttribute,
}: {
  analysis: LiveDeliveryPreview;
  current: ContractRow;
  call?: DeliveryStoryCall;
  operation: StoryGapOperation;
  document?: DomainModelDocument;
  session?: EditorClient;
  routeMode: boolean;
  storyId?: string;
  readStory?: ReadStory;
  names: ReadonlyMap<string, string>;
  occurrences: DeliveryOccurrenceIndex;
  acceptanceReceipts?: AcceptanceReceipts | null;
  stale: boolean;
  disabled: boolean;
  onOpenAcceptance: (storyId: string, target?: DeliveryOpenTarget) => void;
  onDebugStep?: (flowId: string, intent: ChainStepOpenIntent) => void;
  onLocateStory?: (flowId: string, stepRef?: string) => void;
  viewRouteConcept?: (focusKey: string, attribute?: string) => void;
  hasAttribute: (name: string) => boolean;
}) {
  const { route, negative } = current;
  const source = negative && caseSource(negative);
  const activeStory = call?.flow.storyId ?? source?.sourceFlowId ?? storyId;
  const compiled = activeStory
    ? uniqueMatch(occurrences.compiled.get(activeStory))
    : undefined;
  const acceptanceStory =
    activeStory && (negative ? !!call : !!compiled || !!call)
      ? activeStory
      : undefined;
  const routeAvailability =
    route &&
    (call || negative) &&
    resolveAcceptanceTarget(
      analysis,
      {
        routeId: route.id,
        ...(call && { storyId: call.flow.storyId, stepRef: call.step.ref }),
        ...(negative && { caseId: negative.id }),
      },
      acceptanceReceipts,
    );
  const debug = routeAvailability ? routeAvailability.target : undefined;
  const readOnlyReason = routeAvailability
    ? routeAvailability.unavailableReason
    : undefined;
  const allowedRoles =
    route &&
    (occurrences.candidates.get(route.id)?.allowedRoleLabels.join(' / ') ||
      (route.method === 'GET' && route.requiresAuth === false
        ? '公开查阅'
        : '内部接口'));
  return (
    <section
      aria-label="契约来源"
      className="space-y-2 px-3.5 py-2.5 wrap-anywhere"
    >
      {call && route && !negative ? (
        <>
          {!routeMode && (
            <div className="space-y-3">
              {onLocateStory && (
                <Button
                  variant="ghost"
                  size="xs"
                  className="float-end text-primary"
                  onClick={() =>
                    onLocateStory(call.flow.storyId, call.step.ref)
                  }
                >
                  定位故事步骤
                </Button>
              )}
              <h2 className="text-base font-semibold">
                {call.step.workObjectLabel}
              </h2>
              <code className="block text-sm">
                {route.method} {route.path}
              </code>
              <p className="text-muted-foreground">
                {call.flow.title} · 第 {call.step.sequence} 步 ·{' '}
                {call.step.actorLabel} · {call.step.activity}
              </p>
            </div>
          )}
          <StoryGapCallFields
            call={call}
            route={route}
            document={document}
            compact={routeMode}
            onViewConcept={viewRouteConcept}
            hasAttribute={hasAttribute}
          />
        </>
      ) : (
        call && (
          <p>
            第 {call.step.sequence} 步 · {call.step.activity}《
            {call.step.workObjectLabel}》 · {call.step.actorLabel}
            {' · '}
            <code>{call.step.ref}</code>
          </p>
        )
      )}
      {source && (
        <p className="text-muted-foreground">
          反例来源 · {names.get(source.sourceFlowId) ?? source.sourceFlowId} ·{' '}
          <code>{source.sourceStepRef}</code>
        </p>
      )}
      {call &&
        (!route ||
          !compiled?.steps.some(({ ref }) => ref === call.step.ref)) && (
          <p className="text-muted-foreground">
            {call.step.bindingError ??
              readOnlyReason ??
              '此步骤未编译为可执行用例。'}
          </p>
        )}
      {negative && !debug && (
        <p className="text-muted-foreground">
          {readOnlyReason ?? '此反例缺少可执行绑定。'}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {negative && route && viewRouteConcept && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label={`词典：${route.entityLabel}`}
            data-concept-focus={conceptFocusKey('contract', route.entityRef)}
            onClick={() =>
              viewRouteConcept(conceptFocusKey('contract', route.entityRef))
            }
          >
            词典
          </Button>
        )}
        {acceptanceStory && (
          <Button
            variant="outline"
            size="xs"
            disabled={stale}
            onClick={() =>
              onOpenAcceptance(
                acceptanceStory,
                call || negative
                  ? {
                      ...current.target,
                      ...(call && {
                        storyId: call.flow.storyId,
                        stepRef: call.step.ref,
                      }),
                    }
                  : undefined,
              )
            }
          >
            查看 Bruno 验收步骤
          </Button>
        )}
        {call && onLocateStory && (routeMode || !route || negative) && (
          <Button
            variant="outline"
            size="xs"
            onClick={() => onLocateStory(call.flow.storyId, call.step.ref)}
          >
            定位故事步骤
          </Button>
        )}
        {debug && onDebugStep && (
          <Button
            variant="outline"
            size="xs"
            disabled={disabled}
            onClick={() => onDebugStep(debug.storyId, debug.intent)}
          >
            打开联调
          </Button>
        )}
      </div>
      {route && (
        <>
          <p className="text-muted-foreground">允许角色 · {allowedRoles}</p>
          {session && readStory && route.method === 'GET' && (
            <ReadStoryRoles
              key={`${readStory.id}:${route.id}`}
              session={session}
              story={readStory}
              routeId={route.id}
              bindings={analysis.readBindings ?? []}
              disabled={disabled}
            />
          )}
          <RouteLinks analysis={analysis} route={route} />
          {operation && (
            <details data-concept-details={`operation:${route.id}`}>
              <summary className="cursor-pointer py-1">
                OpenAPI 3.1 · {route.method}
                {route.domainWrite?.requiresIfMatch ? ' · If-Match 必填' : ''}
              </summary>
              <pre className="whitespace-pre-wrap wrap-anywhere rounded bg-muted p-2">
                {JSON.stringify(operation, null, 2)}
              </pre>
            </details>
          )}
        </>
      )}
    </section>
  );
}
