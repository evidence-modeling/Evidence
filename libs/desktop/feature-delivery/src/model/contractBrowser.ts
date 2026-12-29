import {
  deliveryCaseSource as caseSource,
  deliveryNegativeStoryCall,
  type DeliveryOccurrenceIndex,
  type DeliveryStoryCall as ContractCall,
} from '@evidence/acceptance-compiler';
import type {
  DeliveryReviewRoute,
  LiveDeliveryPreview,
  RouteNegativeCase,
} from '@evidence/desktop-contracts/delivery';
import type {
  DeliveryOperation,
  DeliveryOperationFlow,
} from './deliveryStories';

export type ContractBrowseMode = 'stories' | 'routes' | 'negative';

export interface DeliveryOpenTarget {
  storyId?: string;
  stepRef?: string;
  sequence?: number;
  routeId?: string | null;
  caseId?: string;
  requestId?: number;
  concept?: { entityId: string; attribute?: string; revision?: number };
}

export interface ContractBrowseView {
  context?: string | undefined;
  storyId?: string | undefined;
  query?: string | undefined;
  selection?: DeliveryOpenTarget | undefined;
  requested?: boolean | undefined;
  focus?: boolean | undefined;
  evidenceTab?: string | undefined;
  exampleLabel?: string | undefined;
  prerequisitesCase?: string | undefined;
}

export interface ContractRow {
  target: DeliveryOpenTarget;
  route?: DeliveryReviewRoute | undefined;
  call?: ContractCall | undefined;
  operation?: DeliveryOperation | undefined;
  negative?: RouteNegativeCase | undefined;
  root?: true;
}

/** Match within the current expanded table, preserving missing and duplicate rows. */
export function resolveContractTarget(
  rows: readonly ContractRow[],
  target: DeliveryOpenTarget,
) {
  const { sequence, ...identity } = target;
  let found: ContractRow | undefined;
  for (const row of rows) {
    if (!matchesContractTarget(row, identity)) continue;
    if (found) return { status: 'ambiguous' as const };
    found = row;
  }
  return found && (sequence === undefined || sequence === found.target.sequence)
    ? { status: 'found' as const, row: found }
    : { status: 'missing' as const };
}

const callTarget = ({ location, step }: ContractCall): DeliveryOpenTarget => ({
  storyId: location.flowId,
  stepRef: location.stepKey,
  sequence: step.sequence,
  routeId: step.routeId,
});

export function contractRows(
  analysis: LiveDeliveryPreview,
  mode: ContractBrowseMode,
  index: DeliveryOccurrenceIndex,
  operations?: ReadonlyMap<string, DeliveryOperationFlow>,
): ContractRow[] {
  if (mode === 'stories') {
    const rows: ContractRow[] = [];
    for (const [id, { steps }] of operations ?? []) {
      for (const operation of steps.values()) {
        const { ref, sequence, route } = operation;
        if (index.storySteps.get(id)?.has(ref)) continue;
        rows.push({
          target: { storyId: id, stepRef: ref, routeId: route?.id, sequence },
          operation,
          route,
        });
      }
    }
    for (const call of index.calls) {
      const projection = operations?.get(call.flow.storyId);
      const operation = projection?.steps.get(call.step.ref);
      if (projection?.kind === 'scenes' && !operation) continue;
      rows.push({
        target: callTarget(call),
        route: call.step.routeId
          ? index.routes.get(call.step.routeId)
          : undefined,
        call,
        operation,
      });
    }
    if (operations?.size) {
      const positions = new Map(
        Array.from(operations.keys(), (id, i) => [id, i]),
      );
      rows.sort(
        (a, b) =>
          (positions.get(a.target.storyId!) ?? Infinity) -
            (positions.get(b.target.storyId!) ?? Infinity) ||
          (a.operation?.sequence ?? a.target.sequence!) -
            (b.operation?.sequence ?? b.target.sequence!),
      );
    }
    return rows;
  }
  if (mode === 'negative')
    return Object.entries(index.defenses).flatMap(([routeId, cases]) =>
      (cases ?? []).map((negative) => {
        const call = deliveryNegativeStoryCall(index, routeId, negative);
        const source = caseSource(negative);
        const operation =
          source &&
          operations?.get(source.sourceFlowId)?.steps.get(source.sourceStepRef);
        const linked =
          operation &&
          negative.sourceOccurrence?.flowId === operation.flowId &&
          negative.sourceOccurrence.occurrenceId === operation.ref &&
          negative.sourceOccurrence.routeId === operation.route?.id
            ? operation
            : undefined;
        return {
          operation: linked,
          target: {
            ...(call
              ? callTarget(call)
              : linked && {
                  storyId: linked.flowId,
                  stepRef: linked.ref,
                  sequence: linked.sequence,
                }),
            routeId,
            caseId: negative.id,
          },
          route: index.routes.get(routeId),
          call,
          negative,
        };
      }),
    );
  const rows: ContractRow[] = analysis.reviewRoutes.map((route) => ({
    target: { routeId: route.id },
    route,
  }));
  if (
    analysis.openapi.paths['/']?.get &&
    !rows.some(({ route }) => route?.path === '/' && route.method === 'GET')
  )
    rows.push({ target: { routeId: 'getApiRoot' }, root: true });
  return rows;
}

export function matchesContractTarget(
  row: ContractRow,
  target: DeliveryOpenTarget,
) {
  const rowTarget = row.target;
  return (
    (target.routeId === undefined || target.routeId === rowTarget.routeId) &&
    (target.storyId === undefined || target.storyId === rowTarget.storyId) &&
    (target.stepRef === undefined || target.stepRef === rowTarget.stepRef) &&
    (target.sequence === undefined || target.sequence === rowTarget.sequence) &&
    (target.caseId === undefined || target.caseId === rowTarget.caseId)
  );
}

function matchesQuery(
  row: ContractRow,
  calls: readonly ContractCall[],
  query: string,
  candidate?: LiveDeliveryPreview['candidateRoutes'][number],
  storyTitle?: string,
) {
  const { route, call, negative, root, operation } = row;
  const callFields = ({ step, flow }: ContractCall) => [
    flow.title,
    flow.storyId,
    step.ref,
    step.activity,
    step.actorRef,
    step.actorLabel,
    step.workObjectRef,
    step.workObjectLabel,
    step.prerequisiteAlias,
  ];
  const values = [
    storyTitle,
    operation?.scene?.title,
    operation?.system.title,
    operation?.step.operation,
    operation?.step.activity,
    operation?.ref,
    route?.operationId,
    route?.operationUses
      ?.map(
        (use) =>
          `${use.storyId}#${use.stepId} ${use.businessStoryId ?? ''} ${use.sceneId ?? ''} ${use.operation}`,
      )
      .join(' '),
    root ? 'GET / 发现服务与可用操作' : '',
    ...calls.flatMap(callFields),
    ...(call ? callFields(call) : []),
    ...(route
      ? [
          route.method,
          route.path,
          route.summary,
          route.entityLabel,
          route.entityRef,
          ...route.allowedPartyRoleRefs,
          ...(candidate?.allowedRoleLabels ?? []),
          ...[
            route.fields,
            route.outputFields,
            route.derived,
            route.serviceIds,
            route.serviceValues,
            route.stamped,
          ].flatMap((fields) =>
            fields.flatMap(({ name, label, meaning }) => [
              name,
              label,
              meaning,
            ]),
          ),
        ]
      : []),
    negative?.title,
    negative?.actingRoleLabel,
    negative?.responseBody?.code,
    negative?.status.toString(),
    negative && caseSource(negative)?.sourceStepRef,
    negative?.origin === 'rule_counterexample'
      ? negative.counterexample.ruleRef
      : undefined,
  ]
    .filter(Boolean)
    .join(' ')
    .toLocaleLowerCase();
  return query.split(/\s+/).every((token) => values.includes(token));
}

export function visibleContractRows(
  rows: readonly ContractRow[],
  view: ContractBrowseView,
  index: DeliveryOccurrenceIndex,
  storyTitles?: ReadonlyMap<string, string>,
) {
  const query = view.query?.trim().toLocaleLowerCase();
  return rows.filter((row) => {
    const routeCalls =
      row.call || row.negative || !row.route
        ? []
        : (index.callsByRoute.get(row.route.id) ?? []);
    if (
      view.context &&
      view.context !==
        (row.route?.contextRef ?? row.call?.flow.primaryContextRef)
    )
      return false;
    const sourceStory =
      (row.negative && caseSource(row.negative)?.sourceFlowId) ??
      row.call?.flow.storyId ??
      row.target.storyId;
    if (
      view.storyId &&
      (sourceStory || row.call || row.negative
        ? view.storyId !== sourceStory
        : !row.route?.operationUses?.some(
            (use) =>
              use.storyId === view.storyId ||
              use.businessStoryId === view.storyId,
          ) &&
          !row.route?.activatedByStories?.includes(view.storyId) &&
          !routeCalls.some(({ flow }) => flow.storyId === view.storyId))
    )
      return false;
    return (
      !query ||
      matchesQuery(
        row,
        routeCalls,
        query,
        index.candidates.get(row.target.routeId ?? ''),
        sourceStory && (storyTitles?.get(sourceStory) ?? sourceStory),
      )
    );
  });
}
