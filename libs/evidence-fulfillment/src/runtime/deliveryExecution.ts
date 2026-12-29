import {
  deliveryIssue,
  type DeliveryFact,
  type DomainGraph,
} from '@evidence/model-core';
import { equalJsonData, type Delivery } from '@evidence/schema';
import type { FulfillmentFactStore } from './fulfillmentFactStore.js';
import type { DeliverySource, DispatchCommand, FactInstance } from './types.js';

/** A copied domain fact alone does not attest a write. Resolve its current version
 * through the aggregate, then join its named inputs to issued records by identity. */
export function deliveryExecutionIssue(
  graph: DomainGraph,
  facts: Pick<FulfillmentFactStore, 'get'>,
  delivery: Delivery,
  command: DispatchCommand,
  asOf: string,
  owners: readonly FactInstance[],
  source?: DeliverySource,
) {
  const { requestRef, resourceRef, resultUse } = delivery;
  const resultId = command.uses?.[resultUse];
  const result = resultId && facts.get(resultId);
  if (
    !result ||
    result.entityRef !== resourceRef ||
    result.emittedAt !== undefined
  )
    return `Missing delivered resource '${resultUse}'.`;
  const address = [result.instanceId];
  let parent = result.parentRefs;
  while (parent.length) {
    if (parent.length !== 1) return 'Ambiguous delivery address.';
    address.unshift(parent[0]!);
    parent = facts.get(parent[0]!)!.parentRefs;
  }
  const write = source?.deliveryWrite(resourceRef, address);
  if (
    !write?.asOf ||
    !equalJsonData(write.values, { ...result.values, id: result.instanceId })
  )
    return 'Delivery requires a current, timed, successful resource write.';
  const requests = owners.filter((owner) => owner.entityRef === requestRef);
  if (
    requests.length !== 1 ||
    !command.basedOn?.includes(requests[0]!.instanceId)
  )
    return 'Expected exactly one matching causal delivery request.';

  const observed = new Map<string, DeliveryFact>();
  function occurrence(id: string): DeliveryFact {
    const prior = observed.get(id);
    if (prior) return prior;
    const stored = facts.get(id)!;
    const fact: DeliveryFact = { id, type: stored.entityRef };
    observed.set(id, fact);
    if (stored.emittedAt && stored.basedOn) {
      fact.operation = 'issue';
      fact.asOf = stored.emittedAt;
      fact.basedOn = stored.basedOn.map(occurrence);
      if (stored.uses)
        fact.uses = new Map(
          Object.entries(stored.uses).map(([name, ref]) => [
            name,
            occurrence(ref),
          ]),
        );
    }
    return fact;
  }
  const uses = new Map<string, DeliveryFact>();
  for (const [name, selection] of Object.entries(write.facts ?? {})) {
    const id = selection.instanceId;
    if (!id) return `Missing identity for '${name}'.`;
    const stored = facts.get(id);
    if (
      !stored ||
      stored.entityRef !== selection.entityRef ||
      (stored.emittedAt &&
        Date.parse(stored.emittedAt) > Date.parse(write.asOf))
    )
      return `Unavailable or later delivery input '${name}'.`;
    // Offline observations include service metadata omitted by the fact schema.
    const data =
      stored.emittedAt === undefined
        ? { ...stored.values, id }
        : { ...stored.values, requestState: stored.requestState };
    if (
      !equalJsonData(stored.values, selection.values) &&
      !equalJsonData(data, selection.values)
    )
      return `Delivery input '${name}' differs from its recorded values.`;
    uses.set(name, occurrence(id));
  }
  const issue = deliveryIssue(delivery, {
    id: '',
    type: command.entityRef,
    asOf,
    basedOn: command.basedOn.map(occurrence),
    uses: new Map([
      [
        resultUse,
        {
          id: result.instanceId,
          type: resourceRef,
          operation: write.operation,
          asOf: write.asOf,
          uses,
        },
      ],
    ]),
  });
  if (issue) return issue;
  for (const ref of delivery.invariantRefs ?? []) {
    const rule = graph.getRule(ref);
    // on_emit invariants run in the normal issuance pipeline before any transition.
    if (
      rule?.kind !== 'invariant' ||
      !(rule.trigger.event === 'on_write'
        ? rule.trigger.subjectRef === resourceRef &&
          write.invariantRefs.includes(ref)
        : rule.trigger.event === 'on_emit' &&
          rule.trigger.subjectRef === command.entityRef)
    )
      return `Missing delivery invariant '${ref}'.`;
  }
  return undefined;
}
