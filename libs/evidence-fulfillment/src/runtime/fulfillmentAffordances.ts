import {
  executeRule,
  resolveRuleBindings,
  type DomainGraph,
} from '@evidence/model-core';
import { isTimestampText } from '@evidence/schema';
import type { FulfillmentFactStore } from './fulfillmentFactStore.js';
import type { FulfillmentModelIndexes } from './fulfillmentModelIndexes.js';
import type { FulfillmentRequestTransitions } from './fulfillmentRequestTransitions.js';
import type { DynamicAffordance } from './types.js';

export function fulfillmentAffordancesOf(
  graph: DomainGraph,
  {
    affordancesByOwner,
    allowed,
    receiptsByEntity,
    rulesBySubject,
  }: Pick<
    FulfillmentModelIndexes,
    'affordancesByOwner' | 'allowed' | 'receiptsByEntity' | 'rulesBySubject'
  >,
  facts: Pick<FulfillmentFactStore, 'get' | 'lineage' | 'alreadyEmitted'>,
  {
    deadlines,
    remedyProblem,
  }: Pick<FulfillmentRequestTransitions, 'deadlines' | 'remedyProblem'>,
  instanceId: string,
  role: string | undefined,
  asOf: string,
  advanced: string | undefined,
): DynamicAffordance[] {
  const fact = facts.get(instanceId);
  if (!fact) return [];
  let state = fact.requestState;
  let matchedRules = fact.matchedRuleRefs ?? [];
  if (state === 'open' && asOf !== advanced) {
    if (!isTimestampText(asOf)) throw new Error('Invalid business clock.');
    const scheduled = deadlines(fact, asOf)[0];
    state = scheduled?.nextState ?? state;
    matchedRules = scheduled?.matchedRuleRefs ?? matchedRules;
  }
  const matched = affordancesByOwner.get(fact.entityRef);
  if (!matched) return [];
  const ancestors = facts.lineage([instanceId]);
  return matched.map(({ route, entity }) => {
    const branch = route.breachBranch;
    let reason: string | undefined;
    if (!allowed(entity, role, route.id)) reason = 'role.forbidden';
    else if (
      (branch &&
        (state !== 'breached' || remedyProblem(branch, matchedRules))) ||
      (route.purpose === 'confirm' && state && state !== 'open')
    )
      reason = 'state.conflict';
    else if (
      (route.shape === 'singleton' ||
        receiptsByEntity
          .get(entity.id)
          ?.some(
            (receipt) => receipt.topologyKind === 'exclusive_singleton',
          )) &&
      facts.alreadyEmitted(entity.id, fact)
    )
      reason = 'state.conflict';
    else
      for (const rule of rulesBySubject.get(entity.id) ?? []) {
        if (rule.trigger!.event !== 'before_emit') continue;
        // Guards reading as-yet unknown command input are checked when it is submitted.
        const outcome = executeRule(graph, rule, () =>
          resolveRuleBindings(graph, rule, ancestors, asOf),
        );
        if (outcome.value === false) {
          reason = rule.id;
          break;
        }
      }
    return {
      routeId: route.id,
      entityRef: entity.id,
      purpose: route.purpose,
      status: reason ? ('blocked' as const) : ('ready' as const),
      reason,
    };
  });
}
