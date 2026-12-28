import {
  executeRule,
  resolveRuleBindings,
  ruleReadsClock,
  type DomainGraph,
  type RuleExecutionOutcome,
  type RuleFact,
} from '@evidence/model-core';
import {
  isTimestampText,
  timeAttributeOf,
  type RuleAST,
} from '@evidence/schema';
import type { DeliveryBreachBranch } from '../delivery/routeAddressing.js';
import type { FulfillmentFactStore } from './fulfillmentFactStore.js';
import type { FulfillmentModelIndexes } from './fulfillmentModelIndexes.js';
import type {
  EvidenceFactInstance,
  FactInstance,
  RequestTransition,
  RuntimePorts,
} from './types.js';

const decisionKey = (instanceId: string, ruleRef: string) =>
  JSON.stringify([instanceId, ruleRef]);

function absentEvidenceFor(graph: DomainGraph, requestRef: string) {
  const pair = graph.fulfillmentPair(requestRef);
  if (!pair) return new Set<string>();
  const absent = new Set(
    [...pair.confirmations, ...pair.proofs, ...pair.confirmationRoles].map(
      (e) => e.id,
    ),
  );
  const sockets = new Set(pair.confirmationRoles.map((e) => e.id));
  for (const confirmation of pair.confirmations)
    for (const edge of graph.outgoing(confirmation.id)) {
      const target = graph.getEntity(edge.targetRef);
      if (
        edge.kind === 'references' &&
        target?.category === 'role' &&
        target.kind === 'evidence'
      )
        sockets.add(target.id);
    }
  for (const socket of sockets) {
    absent.add(socket);
    for (const edge of graph.incoming(socket))
      if (edge.kind === 'plays_role') absent.add(edge.sourceRef);
  }
  return absent;
}

export function createFulfillmentRequestTransitions(
  graph: DomainGraph,
  {
    deadlineRules,
    expirationsByRequest,
  }: Pick<FulfillmentModelIndexes, 'deadlineRules' | 'expirationsByRequest'>,
  facts: Pick<
    FulfillmentFactStore,
    | 'lineage'
    | 'descendantsInRequest'
    | 'nearestOfType'
    | 'get'
    | 'emittedCount'
    | 'isAvailableId'
    | 'add'
    | 'closeRequest'
    | 'openRequestIds'
  >,
  ports: Pick<RuntimePorts, 'idGenerator' | 'isSimulatedFact'>,
  observed: Map<string, RuleExecutionOutcome>,
) {
  function expiryMatches(
    requestRef: string,
    expiryRuleRef: string | undefined,
    matches: readonly string[],
  ) {
    if (expiryRuleRef !== undefined) return matches.includes(expiryRuleRef);
    return (
      !matches.length ||
      deadlineRules.get(requestRef)?.some(({ id }) => matches.includes(id)) ===
        true
    );
  }
  function remedyProblem(
    branch: DeliveryBreachBranch,
    matches: readonly string[],
  ) {
    if (
      expirationsByRequest
        .get(branch.breachedRequestRef)
        ?.some(({ edge }) =>
          expiryMatches(branch.breachedRequestRef, edge.breachRuleRef, matches),
        )
    )
      return 'Request automatically expired.';
    if (branch.breachRuleRef)
      return matches.includes(branch.breachRuleRef)
        ? undefined
        : `Breach rule '${branch.breachRuleRef}' did not cause this request to breach; matched: ${matches.join(', ') || 'none'}.`;
    const outcomes = graph.breachOutcomesOf(branch.breachedRequestRef);
    const rules = graph.fulfillmentPair(branch.breachedRequestRef)?.breachRules;
    if (outcomes.length > 1 && (rules?.length ?? 0) > 1)
      return `Ambiguous remedy '${branch.relationshipRef}': specify breachRuleRef for this outcome. Matching rules: ${matches.join(', ') || 'none'}.`;
    return undefined;
  }
  function requestInputs(
    request: FactInstance,
    rule: RuleAST,
    clock: string,
    candidate?: EvidenceFactInstance,
    onBoundFacts?: (facts: readonly RuleFact[]) => void,
  ) {
    const family = new Map(
      facts
        .lineage([request.instanceId, ...(candidate?.parentRefs ?? [])])
        .map((f) => [f.instanceId, f]),
    );
    for (const fact of facts.descendantsInRequest(request)) {
      const owners = facts.nearestOfType([fact.instanceId], request.entityRef);
      if (
        request.requestState === undefined ||
        (owners.length === 1 && owners[0].instanceId === request.instanceId)
      )
        family.set(fact.instanceId, fact);
    }
    if (candidate) family.set(candidate.instanceId, candidate);
    const eligibleFacts = [...family.values()].filter(
      (f) =>
        (f.emittedAt === undefined ||
          Date.parse(f.emittedAt) <= Date.parse(clock)) &&
        (f.entityRef !== request.entityRef ||
          f.instanceId === request.instanceId),
    );
    return resolveRuleBindings(
      graph,
      rule,
      eligibleFacts,
      clock,
      absentEvidenceFor(graph, request.entityRef),
      onBoundFacts,
    );
  }
  function decisions(
    request: FactInstance,
    rules: readonly RuleAST[],
    asOf: string,
    outcomes?: RuleExecutionOutcome[],
    candidate?: EvidenceFactInstance,
  ): RequestTransition[] {
    if (!request.requestState) return [];
    const isSimulated = ports.isSimulatedFact;
    let simulated = isSimulated?.(request.instanceId) ?? false;
    const hits = rules.filter((rule) => {
      let simulatedInput = false;
      const outcome = executeRule(graph, rule, () =>
        requestInputs(
          request,
          rule,
          asOf,
          candidate,
          isSimulated &&
            ((bound) => {
              simulatedInput ||= bound.some(
                ({ instanceId }) =>
                  instanceId !== undefined && isSimulated(instanceId),
              );
            }),
        ),
      );
      if (simulatedInput) outcome.provenance = 'simulation';
      simulated ||= simulatedInput;
      if (outcomes) {
        outcomes.push(outcome);
        observed.set(decisionKey(request.instanceId, rule.id), outcome);
      }
      return outcome.value === true;
    });
    const breach = hits.filter((rule) => rule.kind === 'breach');
    const deciding = breach.length ? breach : hits;
    return deciding.length
      ? [
          {
            requestInstanceId: request.instanceId,
            previousState: request.requestState,
            nextState: breach.length ? 'breached' : 'completed',
            ...(simulated && { provenance: 'simulation' as const }),
            ...(deciding.length === 1 && { ruleRef: deciding[0].id }),
            matchedRuleRefs: hits.map(({ id }) => id).sort(),
          },
        ]
      : [];
  }
  function deadlines(
    request: FactInstance,
    asOf: string,
    outcomes?: RuleExecutionOutcome[],
  ) {
    const rules = deadlineRules.get(request.entityRef);
    const implicitExpiry =
      !rules &&
      expirationsByRequest
        .get(request.entityRef)
        ?.some(({ edge }) => edge.breachRuleRef === undefined);
    if (!rules && !implicitExpiry) return [];
    const field = timeAttributeOf(
      graph.getEntity(request.entityRef)!,
      'deadline',
    );
    const due = field && request.values[field.name];
    if (!isTimestampText(due)) return [];
    const elapsed = Date.parse(asOf) - Date.parse(due);
    if (elapsed < 0) return [];
    if (!rules)
      return [
        {
          requestInstanceId: request.instanceId,
          previousState: 'open',
          nextState: 'breached',
          ...(ports.isSimulatedFact?.(request.instanceId) && {
            provenance: 'simulation' as const,
          }),
          matchedRuleRefs: [],
        },
      ] satisfies RequestTransition[];
    // At equality an explicit clock predicate decides whether the window
    // has closed. Implicit timeouts still start strictly after the deadline.
    const eligible = elapsed === 0 ? rules.filter(ruleReadsClock) : rules;
    return decisions(request, eligible, asOf, outcomes);
  }
  function transition(changes: RequestTransition[], deadlineAsOf?: string) {
    for (const change of changes) {
      const request = facts.get(change.requestInstanceId);
      if (request?.emittedAt === undefined) continue;
      const expirations = expirationsByRequest.get(request.entityRef);
      if (
        expirations &&
        deadlineAsOf !== undefined &&
        change.nextState === 'breached'
      ) {
        const records: EvidenceFactInstance[] = [];
        for (const { edge, record } of expirations) {
          if (
            records.some(({ entityRef }) => entityRef === record.id) ||
            !expiryMatches(
              request.entityRef,
              edge.breachRuleRef,
              change.matchedRuleRefs,
            )
          )
            continue;
          const instanceId = ports.idGenerator(
            record.key,
            facts.emittedCount + records.length + 1,
          );
          if (
            !facts.isAvailableId(instanceId) ||
            records.some((fact) => fact.instanceId === instanceId)
          )
            throw new Error(`Unavailable instance ID '${instanceId}'.`);
          const occurrence = timeAttributeOf(record, 'occurrence');
          records.push({
            instanceId,
            entityRef: record.id,
            entityKey: record.key,
            contextRef: record.contextRef,
            parentRefs: [request.instanceId],
            emittedAt: deadlineAsOf,
            values: {
              id: instanceId,
              ...(occurrence && { [occurrence.name]: deadlineAsOf }),
            },
          });
        }
        for (const record of records) facts.add(record);
      }
      facts.closeRequest(request, change);
    }
  }
  function advance(asOf: string) {
    const changes = facts
      .openRequestIds()
      .flatMap((id) => deadlines(facts.get(id)!, asOf, []));
    transition(changes, asOf);
    return changes;
  }
  return {
    requestInputs,
    decisions,
    deadlines,
    transition,
    advance,
    remedyProblem,
    lastDecision: (id: string, ruleRef: string) =>
      observed.get(decisionKey(id, ruleRef)),
    snapshotDecisions: () => new Map(observed),
  };
}

export type FulfillmentRequestTransitions = ReturnType<
  typeof createFulfillmentRequestTransitions
>;
