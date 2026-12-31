import { evaluateRuleOnExample } from '@evidence/cel';
import type { StoryRehearsal } from '@evidence/fulfillment';
import {
  createDomainGraph,
  extractRuleAttributeAccesses,
  planIssueLineage,
  selectStoryPlans,
  strictValidateDomainModel,
  type StoryExecutionInstance,
  type DomainGraph,
  type ResolvedStoryStep as Step,
} from '@evidence/model-core';
import {
  isContractEntity,
  isTimestampText,
  type DomainModelDocument,
} from '@evidence/schema';
import {
  hasAmount,
  minorUnits,
  negotiation,
  price,
  quantity,
} from './procurement.js';
import { replayPrefix } from './replayPrefix.js';
import { instance, replayBusiness } from './replayBusiness.js';

export function simulationIssues(
  document: DomainModelDocument,
  rehearsals: StoryRehearsal[] = replayBusiness(document),
) {
  const issues: string[] = [];
  if (!strictValidateDomainModel(document).valid)
    issues.push('Invalid stored model');
  if (!rehearsals.length) issues.push('No persisted rehearsal');
  for (const replay of rehearsals) {
    if (
      replay.status !== 'passed' ||
      !replay.results.length ||
      replay.provenance !== 'simulation' ||
      replay.results.some((r) => r.provenance !== 'simulation')
    )
      issues.push(
        `${replay.storyId}: expected a successful simulated rehearsal (${replay.status}: ${replay.gaps.map((g) => g.code).join(', ')})`,
      );
  }
  if (
    selectStoryPlans(document).some(
      (plan) => plan.composite && plan.source.provenance !== 'simulation',
    ) ||
    document.assumptions?.some((a) => a.status !== 'ai_assumed') ||
    document.disputes?.some((d) => d.status !== 'pending_review')
  )
    issues.push('Simulation or review was promoted to real evidence');
  return issues;
}

// Scope each instance chain to one expansion. The same step ID can occur in
// multiple imports, and the same price on two orders is not an identity.
export function savedFlows(
  document: DomainModelDocument,
  runs = replayBusiness(document),
) {
  const graph = createDomainGraph(document);
  const plans = new Map(
    selectStoryPlans(document).map((plan) => [plan.storyId, plan]),
  );
  return runs.flatMap((run) => {
    if (run.status !== 'passed') return [];
    const plan = plans.get(run.storyId)!;
    const main = planIssueLineage(plan);
    if (!main.steps.length) return [];
    const results = new Map(run.results.map((r) => [r.ref, r]));
    const facts = new Map<string, StoryExecutionInstance>();
    for (const step of main.steps) {
      const result = results.get(step.ref);
      const fact = result && instance(result);
      if (
        !fact ||
        !result?.status ||
        result.status < 200 ||
        result.status >= 300
      )
        return [];
      facts.set(step.ref, fact);
    }
    const linked = (child: Step, parent: Step) => {
      const id = facts.get(parent.ref)!.id;
      const result = results.get(child.ref)!;
      return (
        child.basedOn.includes(parent.ref) &&
        result.parentInstanceIds?.includes(id) === true &&
        (!result.basedOn || result.basedOn.includes(id))
      );
    };
    const ofKind = (kind: string) =>
      main.steps.filter((s) => graph.getEntity(s.workObjectRef)?.kind === kind);
    return [
      {
        graph,
        plan,
        main,
        linked,
        ofKind,
        values: (s: Step) => facts.get(s.ref)!.data ?? {},
        evidence: (s: Step) => ({
          instanceId: facts.get(s.ref)!.id,
          parentInstanceIds: results.get(s.ref)!.parentInstanceIds,
          requestTransitions: results.get(s.ref)!.transitions,
        }),
      },
    ];
  });
}

// The judge and deterministic checks must see the same root-local observations.
export function businessReplays(
  document: DomainModelDocument,
  runs = replayBusiness(document),
) {
  return runs.map(({ storyId, route, provenance, status, gaps, results }) => ({
    storyId,
    route,
    provenance,
    status,
    gaps,
    steps: results,
  }));
}

export function declaredPrice(
  graph: DomainGraph,
  subjectId: string,
  amount: number,
) {
  for (const field of graph.attributesOf(subjectId)) {
    if (!price.test(`${field.name} ${field.label}`)) continue;
    const rule = graph.derivationRule(subjectId, field.name);
    if (!rule || Object.keys(rule.bindings).length) continue;
    if (
      minorUnits(
        field,
        evaluateRuleOnExample(graph.document, rule, {
          bindings: {},
          asOf: null,
        }),
      ) === amount
    )
      return true;
  }
  return false;
}

export function priceBehavior(id: string, document: DomainModelDocument) {
  const flows = savedFlows(document);
  // Only replay self-contained price prefixes. A detached template cannot
  // substitute for a caller's selected quote or its actual parent instance.
  const composed = flows.filter(({ plan, main, linked }) => {
    if (plan.occurrences.length < 2 || main.steps.length !== plan.rows.length)
      return false;
    const parents = new Map(main.steps.map((step) => [step.ref, step]));
    return plan.rows.every(
      (row) =>
        !Object.keys(row.uses).length &&
        !Object.keys(row.pathParameters ?? {}).length &&
        row.basedOn.every((ref) => {
          const parent = parents.get(ref);
          return parent && linked(parents.get(row.ref)!, parent);
        }),
    );
  });
  for (const { graph, main, linked, ofKind, values } of composed.length
    ? composed
    : flows.filter(({ plan }) => plan.occurrences.length < 2)) {
    const offers = ofKind('proposal');
    const orders = ofKind('contract');
    const bills = ofKind('fulfillment_request');
    const confirmations = ofKind('fulfillment_confirmation');
    const amount = (step: Step, n: number) =>
      hasAmount(
        graph,
        step.workObjectRef,
        values(step),
        n,
        /price|paid|due|amount|total|价|实付|应付|金额/iu,
      );
    const units = (step: Step, n: number) =>
      graph
        .attributesOf(step.workObjectRef)
        .some(
          (a) =>
            quantity.test(`${a.name} ${a.label}`) && values(step)[a.name] === n,
        );
    const days = (step: Step, n: number) =>
      graph
        .attributesOf(step.workObjectRef)
        .some(
          (a) =>
            /交期|交货天|交付天|天数|days?|lead_time/iu.test(
              `${a.name} ${a.label}`,
            ) &&
            !quantity.test(`${a.name} ${a.label}`) &&
            [n, `${n * 24}h`, `${n * 86400}s`].includes(
              values(step)[a.name] as string | number,
            ),
        );
    if (
      id === 'FM02' &&
      offers.some((o) => {
        const expiry = values(o).expired_at;
        return (
          amount(o, 80000) &&
          isTimestampText(expiry) &&
          !!o.asOf &&
          Date.parse(expiry) - Date.parse(o.asOf) === 7 * 86400000
        );
      })
    )
      return true;
    if (
      id === 'FM04' &&
      offers.some(
        (o) =>
          amount(o, 2000) &&
          ofKind('rfp').some(
            (r) => linked(o, r) && r.actorRef !== o.actorRef && units(r, 8),
          ),
      )
    )
      return true;
    if (
      id === 'FM07' &&
      offers.length === 2 &&
      offers.every((o) => amount(o, 9900)) &&
      offers[0]!.asOf !== offers[1]!.asOf &&
      graph
        .subjectMattersOf(offers[0]!.workObjectRef)
        .some((a) =>
          graph
            .subjectMattersOf(offers[1]!.workObjectRef)
            .some((b) => a.id === b.id),
        )
    )
      return true;
    for (const order of orders) {
      if (id === 'FM03' && units(order, 3) && amount(order, 10000)) return true;
      if (id === 'FM05' || id === 'SE05') {
        const chain = negotiation(
          graph,
          main.steps,
          order,
          id === 'SE05' ? 3 : 2,
        );
        if (
          !chain ||
          orders.length !== 1 ||
          chain.some((s, i) => !linked(chain[i + 1] ?? order, s))
        )
          continue;
        if (
          id === 'FM05' &&
          amount(chain[1]!, 10000) &&
          amount(chain[3]!, 9500) &&
          amount(order, 9500)
        )
          return true;
        if (id !== 'SE05') continue;
        const contract = graph.getEntity(order.workObjectRef);
        if (!isContractEntity(contract) || !contract.roleRefs) continue;
        const [buyer, seller] = contract.roleRefs;
        if (
          units(chain[0]!, 10) &&
          amount(chain[1]!, 120000) &&
          days(chain[1]!, 7) &&
          units(chain[2]!, 12) &&
          days(chain[2]!, 5) &&
          amount(chain[3]!, 115000) &&
          days(chain[3]!, 7) &&
          units(chain[4]!, 12) &&
          days(chain[4]!, 6) &&
          amount(chain[5]!, 115000) &&
          days(chain[5]!, 6) &&
          units(order, 12) &&
          amount(order, 115000) &&
          days(order, 6) &&
          bills.some(
            (request) =>
              request.actorRef === buyer &&
              linked(request, order) &&
              confirmations.some(
                (delivery) =>
                  delivery.actorRef === seller &&
                  linked(delivery, request) &&
                  confirmations.some(
                    (receipt) =>
                      receipt.actorRef === buyer && linked(receipt, delivery),
                  ),
              ),
          )
        )
          return true;
        continue;
      }
      const selected = offers.filter((o) => linked(order, o));
      if (selected.length !== 1) continue;
      const offer = selected[0]!;
      if (
        !graph
          .outgoing(offer.workObjectRef)
          .some(
            (e) => e.kind === 'signs' && e.targetRef === order.workObjectRef,
          )
      )
        continue;
      const rejects = (
        step: Step,
        field: string,
        changed: unknown,
        outstanding?: Step,
      ) => {
        if (!step.asOf) return false;
        const { prefix, command, ids } = replayPrefix(graph, main, step);
        prefix.advanceClock(step.asOf);
        const billId = outstanding && ids.get(outstanding.ref);
        const trial = prefix.fork();
        const result = trial.dispatch(
          command(step, step.asOf, { ...step.values, [field]: changed }),
        );
        if (billId) {
          const normal = prefix.dispatch(command(step, step.asOf));
          if (!normal.ok || prefix.get(billId)?.requestState !== 'completed')
            return false;
          if (result.ok) return trial.get(billId)?.requestState === 'open';
        }
        if (result.ok || !result.failedRuleRef) return false;
        const failed = graph.getRule(result.failedRuleRef);
        return (
          !!failed &&
          extractRuleAttributeAccesses(failed).accesses.some(
            (a) => a.entityRef === step.workObjectRef && a.attribute === field,
          )
        );
      };
      if (
        id === 'FM06' &&
        amount(offer, 8000) &&
        graph
          .attributesOf(order.workObjectRef)
          .some(
            (a) =>
              quantity.test(`${a.name} ${a.label}`) &&
              order.values[a.name] === 10 &&
              rejects(order, a.name, 9),
          )
      )
        return true;
      if (!amount(order, 19900) || !amount(offer, 19900)) continue;
      const bill = bills.find((b) => linked(b, order) && amount(b, 19900));
      if (!bill) continue;
      const rejectsLower = (step: Step, outstanding?: Step) =>
        graph
          .attributesOf(step.workObjectRef)
          .some(
            (a) =>
              minorUnits(a, step.values[a.name]) === 19900 &&
              rejects(
                step,
                a.name,
                a.valueType === 'money'
                  ? { currency: 'CNY', minorUnits: 9900 }
                  : 9900,
                outstanding,
              ),
          );
      if (id === 'FM09' && rejectsLower(order)) return true;
      const outsideWindow = (sale: Step, at: string | undefined) => {
        if (!at) return false;
        const { prefix, command } = replayPrefix(graph, main, sale);
        // If a price was not yet published, it cannot be selected at all.
        const quote = offers.find((o) => linked(sale, o));
        if (!quote?.asOf) return false;
        if (Date.parse(quote.asOf) > Date.parse(at)) return true;
        const probe = prefix.dispatch(command(sale, at));
        return !probe.ok && !!probe.failedRuleRef;
      };
      if (
        id === 'FM10' &&
        order.asOf?.includes('T13:59:') &&
        rejectsLower(order) &&
        orders.some(
          (later) =>
            later.asOf?.includes('T14:00:') &&
            amount(later, 9900) &&
            outsideWindow(order, later.asOf) &&
            outsideWindow(later, order.asOf) &&
            offers.some(
              (o) => o !== offer && linked(later, o) && amount(o, 9900),
            ) &&
            bills.some((b) => linked(b, later) && amount(b, 9900)),
        ) &&
        confirmations.some(
          (c) =>
            linked(c, bill) &&
            c.asOf?.includes('T14:01:') &&
            amount(c, 19900) &&
            rejectsLower(c, bill),
        )
      )
        return true;
    }
  }
  return false;
}

// Require a real read of the catalog field at signing. Change the signed
// input independently to distinguish stored prices from a current-price read.
export function lockedCatalog(document: DomainModelDocument) {
  for (const { graph, main, linked, ofKind, values } of savedFlows(document)) {
    for (const confirmation of ofKind('fulfillment_confirmation')) {
      const requests = ofKind('fulfillment_request').filter((r) =>
        linked(confirmation, r),
      );
      if (requests.length < 2) continue;
      const orders = ofKind('contract');
      const amounts = new Set<number>();
      const seen = new Set<string>();
      for (const request of requests) {
        const refs = new Set(request.basedOn);
        for (const ref of refs)
          for (const older of main.steps.find((s) => s.ref === ref)?.basedOn ??
            [])
            refs.add(older);
        const matches = orders.filter((o) => refs.has(o.ref));
        if (matches.length !== 1) continue;
        const order = matches[0]!;
        const subject = graph.subjectMattersOf(order.workObjectRef);
        const snapshot = graph
          .attributesOf(order.workObjectRef)
          .find(
            (a) =>
              price.test(`${a.name} ${a.label}`) &&
              minorUnits(a, values(order)[a.name]) !== undefined,
          );
        if (!snapshot) continue;
        const origin = graph.derivationRule(order.workObjectRef, snapshot.name);
        const reads = origin
          ? extractRuleAttributeAccesses(origin).accesses
          : snapshot.source?.kind === 'reference'
            ? [snapshot.source]
            : [];
        if (
          !reads.some(
            (a) =>
              subject.some((t) => t.id === a.entityRef) &&
              price.test(
                `${a.attribute} ${graph.attribute(a.entityRef, a.attribute)?.label}`,
              ),
          )
        )
          continue;
        const locked = minorUnits(snapshot, values(order)[snapshot.name])!;
        const principal = graph
          .attributesOf(request.workObjectRef)
          .find(
            (a) =>
              /amount|principal|due|金额|本金|应付|核销/iu.test(
                `${a.name} ${a.label}`,
              ) && minorUnits(a, values(request)[a.name]) === locked,
          );
        if (!principal) continue;
        const orderField = graph.derivationRule(
          request.workObjectRef,
          principal.name,
        );
        const source = principal.source;
        if (
          source?.kind === 'reference' &&
          source.entityRef === order.workObjectRef &&
          source.attribute === snapshot.name
        ) {
          seen.add(order.ref);
          amounts.add(locked);
          continue;
        }
        if (!orderField?.target) continue;
        const changed = locked + 1200;
        const bindings = Object.fromEntries(
          Object.entries(orderField.bindings).flatMap(([alias, b]) =>
            'ref' in b && b.ref === order.workObjectRef
              ? [
                  [
                    alias,
                    {
                      ...values(order),
                      [snapshot.name]:
                        snapshot.valueType === 'money'
                          ? { currency: 'CNY', minorUnits: changed }
                          : changed,
                    },
                  ],
                ]
              : [],
          ),
        );
        const result = evaluateRuleOnExample(document, orderField, {
          bindings,
          asOf: request.asOf ?? null,
        });
        const target = graph.attribute(
          request.workObjectRef,
          orderField.target.attribute,
        );
        if (target && minorUnits(target, result) === changed) {
          seen.add(order.ref);
          amounts.add(locked);
        }
      }
      if (seen.size === requests.length && amounts.size >= 2) return true;
    }
  }
  return false;
}
