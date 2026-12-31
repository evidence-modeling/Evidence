import {
  createDomainGraph,
  storyExecutionIndex,
  resolveStory,
  type DomainGraph,
  type ResolvedStoryStep as Step,
} from '@evidence/model-core';
import type { AttributeAST, DomainModelDocument } from '@evidence/schema';
import { replayPrefix, type ReplayFinding } from './replayPrefix.js';

// Unit and purpose belong to the field, never to an unrelated number in a step.
export function minorUnits(field: AttributeAST, value: unknown) {
  if (
    field.valueType === 'money' &&
    value &&
    typeof value === 'object' &&
    'currency' in value &&
    value.currency === 'CNY' &&
    'minorUnits' in value &&
    typeof value.minorUnits === 'number'
  )
    return value.minorUnits;
  if (field.valueType !== 'int' || typeof value !== 'number') return;
  const unit = `${field.name} ${field.label} ${field.meaning}`;
  if (/minor|cent|人民币分|[（(]分[）)]|单位[为是：:]?分/iu.test(unit))
    return value;
  if (/yuan|元/iu.test(unit)) return value * 100;
  return;
}

export const price =
  /price|单价|售价|标价|成交价|报价|订阅价|每件|金额|amount/iu;
export const quantity = /数量|件数|台数|份数|quantity|qty|units|count/iu;
export function hasAmount(
  graph: DomainGraph,
  id: string,
  values: Record<string, unknown>,
  amount: number,
  hint = price,
) {
  return graph
    .attributesOf(id)
    .some(
      (field) =>
        hint.test(`${field.name} ${field.label}`) &&
        minorUnits(field, values[field.name]) === amount,
    );
}

// Walk backward from the actual signature. Parallel quotes, or a signed type
// with no link to this particular reply, cannot supply a negotiated round.
export function negotiation(
  graph: DomainGraph,
  steps: Step[],
  order: Step,
  rounds: number,
) {
  const chain: Step[] = [];
  let child = order;
  for (let i = 0; i < rounds * 2; i++) {
    const kind = i % 2 === 0 ? 'proposal' : 'rfp';
    const parents = steps.filter(
      (s) =>
        child.basedOn.includes(s.ref) &&
        graph.getEntity(s.workObjectRef)?.kind === kind,
    );
    const parent = parents[0];
    if (
      parents.length !== 1 ||
      !parent ||
      steps.indexOf(parent) >= steps.indexOf(child)
    )
      return;
    if (
      i === 0
        ? !graph
            .outgoing(parent.workObjectRef)
            .some(
              (edge) =>
                edge.kind === 'signs' && edge.targetRef === child.workObjectRef,
            )
        : parent.actorRef === child.actorRef
    )
      return;
    chain.unshift(parent);
    child = parent;
  }
  return chain;
}

export function batchDeliveryFindings(
  document: DomainModelDocument,
): ReplayFinding[] {
  const graph = createDomainGraph(document);
  try {
    for (const story of storyExecutionIndex(document).issueStories) {
      const main = resolveStory(document, story.id);
      const { steps } = main;
      for (const order of steps) {
        const contract = graph.getEntity(order.workObjectRef);
        if (
          contract?.category !== 'evidence' ||
          contract.kind !== 'contract' ||
          !negotiation(graph, steps, order, 1)
        )
          continue;
        const buyer = contract.roleRefs?.[0];
        if (!buyer) continue;
        for (const request of steps) {
          if (
            !request.basedOn.includes(order.ref) ||
            !graph
              .fulfillmentPairs()
              .some(
                (p) =>
                  p.contract?.id === contract.id &&
                  p.request.id === request.workObjectRef &&
                  p.completionRules.length,
              )
          )
            continue;
          const shipments = steps.filter(
            (s) =>
              s.basedOn.includes(request.ref) &&
              s.actorRef !== buyer &&
              graph.getEntity(s.workObjectRef)?.kind ===
                'fulfillment_confirmation',
          );
          const receipts = steps.filter(
            (s) =>
              s.actorRef === buyer &&
              graph.getEntity(s.workObjectRef)?.kind ===
                'fulfillment_confirmation' &&
              shipments.some((batch) => s.basedOn.includes(batch.ref)),
          );
          const [first, last] = receipts;
          if (
            !first ||
            !last ||
            receipts.length !== 2 ||
            shipments.length !== 2 ||
            !receipts.every(
              (r) =>
                shipments.filter((batch) => r.basedOn.includes(batch.ref))
                  .length === 1,
            ) ||
            !shipments.every(
              (batch) =>
                receipts.filter((s) => s.basedOn.includes(batch.ref)).length ===
                1,
            )
          )
            continue;
          const { prefix, ids, emit, command } = replayPrefix(
            graph,
            main,
            first,
          );
          const id = ids.get(request.ref);
          if (!id) continue;
          if (prefix.get(id)?.requestState !== 'open') continue;
          for (const step of steps.slice(
            steps.indexOf(first),
            steps.indexOf(last),
          ))
            emit(prefix, step);
          if (prefix.get(id)?.requestState !== 'open' || !last.asOf) continue;
          // Replace the final signature's shipment by the already signed one.
          const repeated = prefix.fork();
          repeated.advanceClock(last.asOf);
          const replay = repeated.dispatch(
            command({ ...first, ref: last.ref }, last.asOf),
          );
          if (replay.ok && repeated.get(id)?.requestState === 'completed')
            continue;
          emit(prefix, last);
          if (prefix.get(id)?.requestState === 'completed') return [];
        }
      }
    }
  } catch (error) {
    return [
      {
        verdict: 'uncertain',
        reason: `Cannot replay negotiated batches: ${String(error)}`,
      },
    ];
  }
  return [
    {
      verdict: 'fail',
      reason:
        'Expected the accepted proposal on this order, two distinct shipments signed by the buyer, and completion only after both (not duplicate or partial) receipts',
    },
  ];
}
