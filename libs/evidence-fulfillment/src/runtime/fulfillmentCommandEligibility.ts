import type { DomainGraph, RuleExecutionOutcome } from '@evidence/model-core';
import {
  isFulfillmentRequest,
  timeAttributeOf,
  type EvidenceEntityAST,
} from '@evidence/schema';
import type { RouteAddress } from '../delivery/routeAddressing.js';
import type { FulfillmentFactStore } from './fulfillmentFactStore.js';
import type { FulfillmentModelIndexes } from './fulfillmentModelIndexes.js';
import type { FulfillmentRequestTransitions } from './fulfillmentRequestTransitions.js';
import type { RejectFixed } from './fulfillmentCommand.js';
import type { DispatchCommand, FactInstance } from './types.js';

export function checkFulfillmentCommandEligibility(
  graph: DomainGraph,
  {
    routesByEntity,
    ownersByEntity,
    receiptsByEntity,
  }: Pick<
    FulfillmentModelIndexes,
    'routesByEntity' | 'ownersByEntity' | 'receiptsByEntity'
  >,
  facts: Pick<FulfillmentFactStore, 'nearestOfType' | 'alreadyCreated'>,
  transitions: Pick<
    FulfillmentRequestTransitions,
    'lastDecision' | 'remedyProblem'
  >,
  command: DispatchCommand,
  {
    entity,
    route,
    parents,
    ancestors,
  }: {
    entity: EvidenceEntityAST;
    route: RouteAddress | undefined;
    parents: readonly string[];
    ancestors: readonly FactInstance[];
  },
  asOf: string,
  outcomes: RuleExecutionOutcome[],
  failFixed: RejectFixed,
) {
  const { entityRef, parentInstanceIds } = command;
  const entityRoutes = routesByEntity.get(entityRef) ?? [];
  if (
    ancestors.some(
      (parent) =>
        parent.createdAt !== undefined &&
        Date.parse(parent.createdAt) > Date.parse(asOf),
    )
  )
    return failFixed('input.invalid', 'Dependency clock is after the command.');
  const contract =
    isFulfillmentRequest(entity) && entity.contextRef
      ? graph.rootContractOf(entity.contextRef)
      : undefined;
  if (
    contract &&
    graph
      .outgoing(entityRef)
      .some(
        (edge) =>
          edge.kind === 'references' &&
          edge.targetRef === contract.id &&
          edge.targetCardinality?.min === 1,
      ) &&
    !ancestors.some((f) => f.entityRef === contract.id)
  )
    return failFixed('input.invalid', 'Missing upstream contract.');
  if (
    contract &&
    entityRoutes.some((r) => r.uniquenessScope !== undefined) &&
    facts
      .nearestOfType(parentInstanceIds, contract.id)
      .some((owner) => facts.alreadyCreated(entityRef, owner))
  )
    return failFixed(
      'state.conflict',
      'Request already exists for this contract.',
    );
  const owns = ownersByEntity.get(entityRef) ?? [];
  const owners = [
    ...new Map(
      owns
        .flatMap((definition) =>
          facts.nearestOfType(parentInstanceIds, definition.request.id),
        )
        .map((owner) => [owner.instanceId, owner]),
    ).values(),
  ];
  const nativeOwners = owns.filter(
    (p) => p.request.contextRef === entity.contextRef,
  );
  if (
    nativeOwners.length &&
    !owners.some((f) => nativeOwners.some((p) => p.request.id === f.entityRef))
  )
    return failFixed('input.invalid', 'Missing upstream request.');
  if (
    receiptsByEntity.get(entityRef)?.[0]?.topologyKind ===
      'exclusive_singleton' &&
    owners.some((owner) => facts.alreadyCreated(entityRef, owner))
  )
    return failFixed('state.conflict', 'Confirmation already exists.');
  if (owners.some((f) => f.requestState !== 'open'))
    return failFixed(
      'state.conflict',
      `Request is already closed. ${owners
        .filter((f) => f.requestState !== 'open')
        .map(
          (f) =>
            `${f.entityRef}/${f.instanceId} (${f.requestState}; ${f.matchedRuleRefs?.join(', ') ?? 'no rule recorded'})`,
        )
        .join('; ')} at ${asOf}.`,
    );
  const host = graph.channelEntryHost(entityRef);
  if (host && !ancestors.some((f) => f.entityRef === host))
    return failFixed('input.invalid', 'Missing domain participant.');
  const branches = (route ? [route] : entityRoutes).filter(
    (r) => r.breachBranch,
  );
  const branchRequests = [
    ...new Set(branches.map((r) => r.breachBranch!.breachedRequestRef)),
  ].flatMap((ref) => facts.nearestOfType(parents, ref));
  const breachedRequests = branchRequests.filter(
    (f) => f.requestState === 'breached',
  );
  if (breachedRequests.length > 1)
    return failFixed(
      'state.conflict',
      `Ambiguous remedy: multiple breached request instances (${breachedRequests.map(({ instanceId }) => instanceId).join(', ')}).`,
    );
  const expectedBreach = command.expectedBreachRuleRef;
  const selected = breachedRequests[0];
  if (
    selected &&
    expectedBreach &&
    (!selected.matchedRuleRefs?.includes(expectedBreach) ||
      graph.getRule(expectedBreach)?.kind !== 'breach')
  )
    return failFixed(
      'state.conflict',
      `Breach rule '${expectedBreach}' did not cause request '${selected.entityRef}/${selected.instanceId}' to breach at or before ${asOf}; matched: ${selected.matchedRuleRefs?.join(', ') || 'none'}.`,
      expectedBreach,
    );
  if (selected) {
    const candidates = branches.filter(
      (r) => r.breachBranch!.breachedRequestRef === selected.entityRef,
    );
    const matches = selected.matchedRuleRefs ?? [];
    const applicable = candidates.filter(
      (r) => !transitions.remedyProblem(r.breachBranch!, matches),
    );
    if (applicable.length !== 1) {
      const detail = candidates
        .map((r) => transitions.remedyProblem(r.breachBranch!, matches))
        .find(Boolean);
      return failFixed(
        'state.conflict',
        `${detail ?? 'Ambiguous remedy: select an explicit operation.'} Request '${selected.entityRef}/${selected.instanceId}' at ${asOf}.`,
        candidates.length === 1
          ? candidates[0]?.breachBranch?.breachRuleRef
          : undefined,
      );
    }
  }
  if (branches.length && !breachedRequests.length) {
    const errors = branchRequests
      .filter((f) => f.requestState === 'open')
      .flatMap((f) =>
        (graph.fulfillmentDefinition(f.entityRef)?.breachRules ?? []).flatMap(
          (rule) => {
            const outcome = transitions.lastDecision(f.instanceId, rule.id);
            return outcome?.error ? [outcome] : [];
          },
        ),
      );
    outcomes.push(...errors);
    const details = branchRequests
      .map((request) => {
        const entity = graph.getEntity(request.entityRef)!;
        const field = timeAttributeOf(entity, 'deadline');
        const due = field && request.values[field.name];
        const rules = graph
          .fulfillmentDefinition(request.entityRef)
          ?.breachRules.map(({ id }) => id);
        return `request '${request.entityRef}/${request.instanceId}' is ${request.requestState}, deadline ${due ?? 'unknown'}, rules: ${rules?.join(', ') || 'none'}`;
      })
      .join('; ');
    return failFixed(
      'state.conflict',
      errors.length
        ? `This action requires a breached request; decision failed: ${errors.map(({ error }) => error).join('; ')} (${details || 'no causal request'}; asOf ${asOf}).`
        : `This action requires a breached request. ${details || 'No causal request'}; asOf ${asOf}.`,
      errors[0]?.ruleRef,
    );
  }
  return { ok: true as const, owners };
}
