import {
  createDomainGraph,
  type RuleExecutionOutcome,
} from '@evidence/model-core';
import { isTimestampText, type DomainModelDocument } from '@evidence/schema';
import {
  buildRouteAddresses,
  type RouteAddress,
} from '../delivery/routeAddressing.js';
import { fulfillmentAffordancesOf } from './fulfillmentAffordances.js';
import { createFulfillmentCommandProcessor } from './fulfillmentCommand.js';
import {
  createFulfillmentFactStore,
  seedFulfillmentDomainFact,
  seedFulfillmentEvidenceFact,
} from './fulfillmentFactStore.js';
import { indexFulfillmentModel } from './fulfillmentModelIndexes.js';
import { createFulfillmentRequestTransitions } from './fulfillmentRequestTransitions.js';
import { storyDraft, type DispatchRecord } from './storyDraft.js';
import type {
  FactInstance,
  FulfillmentRuntime,
  RuntimePorts,
} from './types.js';

export function createFulfillmentRuntime(
  document: DomainModelDocument,
  ports: RuntimePorts,
): FulfillmentRuntime {
  return prepareFulfillmentRuntime(document)(ports);
}

/** Builds model indexes once for sessions with independent ports and facts. */
export function prepareFulfillmentRuntime(
  document: DomainModelDocument,
  graph = createDomainGraph(document),
  addresses: readonly RouteAddress[] = buildRouteAddresses(document, graph),
) {
  const model = indexFulfillmentModel(document, graph, addresses);
  const tracksDeadline = (entityRef: string) =>
    model.deadlineRules.has(entityRef) ||
    model.expirationsByRequest.has(entityRef);

  function session(
    ports: RuntimePorts,
    instances: Map<string, FactInstance>,
    history: DispatchRecord[],
    observed: Map<string, RuleExecutionOutcome>,
    advanced?: string,
  ): FulfillmentRuntime {
    const facts = createFulfillmentFactStore(instances, tracksDeadline);
    const transitions = createFulfillmentRequestTransitions(
      graph,
      model,
      facts,
      ports,
      observed,
    );
    const clock = () => advanced ?? ports.clock();
    const affordancesOf: FulfillmentRuntime['affordancesOf'] = (
      id,
      role,
      asOf = clock(),
    ) =>
      fulfillmentAffordancesOf(
        graph,
        model,
        facts,
        transitions,
        id,
        role,
        asOf,
        advanced,
      );
    const run = createFulfillmentCommandProcessor(
      graph,
      model,
      facts,
      transitions,
      ports,
      affordancesOf,
    );

    return {
      clock,
      get: (id) => structuredClone(facts.get(id)),
      instances: (entityRef) => structuredClone(facts.list(entityRef)),
      ancestors: (id) => structuredClone(facts.ancestors(id)),
      descendants: (id, entityRef) =>
        structuredClone(facts.descendants(id, entityRef)),
      seedDomainFact: (seed, options) =>
        structuredClone(
          seedFulfillmentDomainFact(
            graph,
            model,
            facts,
            seed,
            options?.refresh,
          ),
        ),
      seedEvidenceFact: (seed) =>
        structuredClone(seedFulfillmentEvidenceFact(graph, facts, seed)),
      dispatch(command, source) {
        const asOf = command.asOf ?? clock();
        const result = run(command, asOf, source);
        history.push({ command: structuredClone(command), asOf, result });
        return structuredClone(result);
      },
      advanceClock(asOf) {
        if (!isTimestampText(asOf)) throw new Error('Invalid business clock.');
        advanced = asOf;
        return transitions.advance(asOf);
      },
      affordancesOf,
      ruleInputs(id, rule, asOf) {
        const fact = facts.get(id);
        if (!fact) throw new Error(`Missing fact '${id}'.`);
        return structuredClone(transitions.requestInputs(fact, rule, asOf));
      },
      lastDecision: (id, ruleRef) =>
        structuredClone(transitions.lastDecision(id, ruleRef)),
      fork: () =>
        session(
          ports,
          facts.snapshot(),
          history.slice(),
          transitions.snapshotDecisions(),
          advanced,
        ),
      exportStoryDraft: (title) =>
        storyDraft(
          graph,
          facts.list().filter((fact) => fact.emittedAt === undefined),
          history,
          title,
        ),
    };
  }
  return (ports: RuntimePorts) => session(ports, new Map(), [], new Map());
}
