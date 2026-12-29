import type { Delivery } from '@evidence/schema';

/** One observed occurrence, not just its entity type. Readers retain the source identity. */
export interface DeliveryFact {
  id: string;
  type: string;
  operation?: string;
  asOf?: string;
  uses?: ReadonlyMap<string, DeliveryFact>;
  basedOn?: readonly DeliveryFact[];
}

/** Check explicit facts along the causal chain; never infer the beneficiary from a role. */
export function deliveryIssue(
  delivery: Delivery,
  confirmation: DeliveryFact,
): string | undefined {
  const requests = confirmation.basedOn?.filter(
    (fact) => fact.type === delivery.requestRef,
  );
  if (requests?.length !== 1)
    return 'The delivery confirmation must be based on exactly one declared request.';
  const request = requests[0]!;
  const result = confirmation.uses?.get(delivery.resultUse);
  if (
    !result ||
    result.type !== delivery.resourceRef ||
    (result.operation !== 'create' &&
      result.operation !== 'update' &&
      result.operation !== 'replace')
  )
    return `Bind '${delivery.resultUse}' to the successful creation or update of the delivered resource.`;
  const cause = result.uses?.get(delivery.requestUse);
  if (cause?.type !== request.type || cause.id !== request.id)
    return `The delivered resource must use this exact request as '${delivery.requestUse}'.`;
  if (request.operation !== 'issue')
    return 'Bind the delivery request to its earlier issuance.';
  let last: number | undefined;
  for (const { asOf } of [request, result, confirmation]) {
    if (!asOf) continue;
    const time = Date.parse(asOf);
    if (last !== undefined && last > time)
      return 'Delivery must follow the request and precede its confirmation.';
    last = time;
  }
  if (!delivery.sharedUses) return;
  const lineage = new Set([request]);
  for (const fact of lineage)
    for (const parent of fact.basedOn ?? []) lineage.add(parent);
  for (const name of delivery.sharedUses) {
    const selected = result.uses?.get(name);
    if (!selected) return `Delivery must use '${name}'.`;
    let named = false;
    let ancestor = false;
    for (const fact of lineage) {
      const expected = fact.uses?.get(name);
      if (expected) {
        if (expected.type !== selected.type || expected.id !== selected.id)
          return `Delivery fact '${name}' differs from the request's causal chain.`;
        named = true;
      }
      // A payment can itself be the causal evidence without a redundant uses alias.
      if (
        fact !== request &&
        fact.type === selected.type &&
        fact.id === selected.id
      )
        ancestor = true;
    }
    if (!named && !ancestor)
      return `No matching '${name}' fact on the request or its causal chain.`;
  }
  return undefined;
}
