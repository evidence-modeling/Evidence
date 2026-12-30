import { rehearseStory } from '@evidence/fulfillment';
import { createDomainGraph, storySources } from '@evidence/model-core';
import {
  isContractEntity,
  isFulfillmentRequest,
  type DomainModelDocument,
} from '@evidence/schema';
import { z } from 'zod';
import {
  declaredPrice,
  lockedCatalog,
  priceBehavior,
  savedFlows,
  simulationIssues,
} from './businessReplay.js';
import { hasAmount, minorUnits, price } from './procurement.js';
import { pendingDecision } from './sensorStoryRules.js';
import { fulfillmentTopologyIssues } from './sensorFulfillmentRules.js';

export const businessId = z.enum([
  'NL01',
  'NL02',
  'NL03',
  'NL04',
  'NL05',
  'NL06',
  'NL07',
  'NL08',
  'NL09',
  'NL10',
  'FM01',
  'FM02',
  'FM03',
  'FM04',
  'FM05',
  'FM06',
  'FM07',
  'FM08',
  'FM09',
  'FM10',
  'FM11',
  'FM12',
  'FM13',
  'FM14',
  'FM15',
  'FM16',
  'FM17',
  'FM18',
  'FM19',
  'FM20',
  'FM21',
  'FM22',
  'FM23',
  'FM24',
  'FM25',
  'TR07',
  'TR08',
  'HP05',
  'SE05',
]);
export type BusinessId = z.infer<typeof businessId>;

export function businessIssues(id: BusinessId, document: DomainModelDocument) {
  const failures = simulationIssues(document);
  const graph = createDomainGraph(document);
  const sources = storySources(document);
  const domains = sources.domainStories.flatMap((s) => s.steps);
  const issues = sources.fulfillmentStories.flatMap((s) =>
    s.steps.filter((step) => step.operation === 'issue'),
  );
  const requests = issues.filter((s) =>
    isFulfillmentRequest(graph.getEntity(s.evidenceRef)),
  );
  const contracts = document.entities.filter(isContractEntity);
  const pairs = graph.fulfillmentPairs();
  const third = document.entities.filter(
    (e) => e.category === 'role' && e.kind === 'third_party',
  );
  const things = document.entities.filter((e) => e.kind === 'thing');
  const offers = document.entities.filter((e) => e.kind === 'proposal');
  const asks = document.entities.filter((e) => e.kind === 'rfp');
  const confirmations = issues.filter(
    (s) => graph.getEntity(s.evidenceRef)?.kind === 'fulfillment_confirmation',
  );
  const money = issues.filter((s) =>
    graph
      .attributesOf(s.evidenceRef)
      .some(
        (f) =>
          minorUnits(f, s.values?.[f.name]) !== undefined ||
          (f.valueType === 'money' && f.derivedByRuleRef),
      ),
  );
  const derivations = document.rules.filter(
    (r) =>
      r.kind === 'derivation' &&
      r.target &&
      issues.some((s) => s.evidenceRef === r.target?.entityRef),
  );
  const check = (ok: unknown, reason: string) => {
    if (!ok) failures.push(`${id}: ${reason}`);
  };
  const linkedPair = () =>
    savedFlows(document).some(({ ofKind, linked }) =>
      ofKind('fulfillment_request').some((r) =>
        ofKind('fulfillment_confirmation').some(
          (c) => linked(c, r) && c.actorRef !== r.actorRef,
        ),
      ),
    );
  const hasDelivery = () =>
    confirmations.some((s) => {
      const proof = graph.getEntity(s.evidenceRef);
      if (proof?.category !== 'evidence' || !proof.delivery) return false;
      const delivery = proof.delivery;
      return (
        s.uses?.[delivery.resultUse] &&
        requests.some((r) => r.evidenceRef === delivery.requestRef) &&
        domains.some(
          (op) =>
            op.operation === 'create' &&
            op.entityRef === delivery.resourceRef &&
            op.uses?.[delivery.requestUse],
        )
      );
    });
  if (id.startsWith('NL')) {
    check(
      pendingDecision(document, {
        step: id === 'NL10' ? undefined : true,
        impact: 'high',
      }),
      'missing high-impact provisional choice on a saved step',
    );
    check(!third.length, 'invented external service obligation');
    if (id !== 'NL10')
      check(
        contracts.length &&
          requests.length &&
          confirmations.length &&
          linkedPair(),
        'need an exercised obligation, not an account of events',
      );
  }
  if (['FM01', 'FM08', 'FM11', 'FM12', 'FM15'].includes(id))
    check(
      !document.entities.some((e) => e.category === 'evidence'),
      'invented commercial evidence',
    );
  if (['FM02', 'FM03', 'FM06', 'FM07', 'FM09', 'FM10'].includes(id))
    check(!asks.length, 'invented solicitation');
  if (['FM02', 'FM04', 'FM07'].includes(id))
    check(!contracts.length && !requests.length, 'offer treated as a sale');
  if (
    [
      'FM02',
      'FM03',
      'FM04',
      'FM05',
      'FM06',
      'FM07',
      'FM09',
      'FM10',
      'SE05',
    ].includes(id)
  )
    check(
      priceBehavior(id, document),
      'the negotiated terms, applicable instance or replayed price change did not hold',
    );
  switch (id) {
    case 'NL01':
    case 'TR07':
      check(
        money.length >= 2 &&
          derivations.some((r) => r.resultType === 'money') &&
          confirmations.length,
        'need traceable revenue and a calculated share',
      );
      if (id === 'TR07') {
        const calculated = new Set(derivations.map((r) => r.target?.entityRef));
        const reviewed = document.assumptions?.some(
          (a) =>
            a.category === 'pricing_and_derivation' &&
            a.status === 'ai_assumed' &&
            a.alternatives.length &&
            a.targetRefs.some((t) =>
              document.stories.some(
                (s) =>
                  s.id === t.storyId &&
                  s.steps.some(
                    (step) =>
                      step.id === t.stepId &&
                      calculated.has(step.workObjectRef),
                  ),
              ),
            ),
        );
        check(reviewed, 'provisional share is not tied to the calculation');
      }
      break;
    case 'NL02':
    case 'NL09':
    case 'FM19':
      check(
        !third.length &&
          contracts.length === 1 &&
          !offers.length &&
          !asks.length &&
          linkedPair(),
        'expected only the two parties and their hand-off',
      );
      break;
    case 'NL03':
      check(
        derivations.some((r) => r.resultType === 'money'),
        'rental charge is not calculated',
      );
      break;
    case 'NL04':
      check(
        requests.length >= 2 && money.length >= 2 && derivations.length,
        'no distinct installments and remaining balance',
      );
      break;
    case 'NL05':
      check(
        confirmations.length + domains.length >= 2,
        'shipment alone cannot prove installation',
      );
      break;
    case 'NL06':
    case 'NL08':
      check(
        things.length >= 2 || pairs.length >= 2 || contracts.length >= 2,
        'missing separate membership/account or usage responsibility',
      );
      break;
    case 'NL07':
      check(
        confirmations.length >= 2 && money.length,
        'no multi-receipt settlement',
      );
      break;
    case 'NL10':
    case 'FM25':
      check(
        !money.length &&
          !offers.length &&
          !asks.length &&
          !third.length &&
          domains.length + issues.length >= 2,
        'expected an internal review, not a sale',
      );
      if (id === 'FM25')
        check(
          derivations.length ||
            issues.some((s) =>
              graph
                .attributesOf(s.evidenceRef)
                .some(
                  (a) =>
                    a.source?.kind === 'capability-output' &&
                    graph.getEntity(a.source.roleRef)?.kind === 'domain' &&
                    s.values?.[a.name] != null,
                ),
            ) ||
            domains.some(
              (s) =>
                s.operation === 'create' &&
                graph.attributesOf(s.entityRef).some((a) => a.derivedByRuleRef),
            ),
          'missing completion-rate calculation',
        );
      break;
    case 'FM01':
    case 'FM08':
    case 'FM15':
      check(
        sources.businessStories.some((story) => {
          const created = new Map<string, string>();
          let matched = false;
          rehearseStory(document, {
            kind: 'business',
            storyId: story.id,
            onStep({ step, target }, result) {
              if (!('entityRef' in step) || !result || !('id' in result))
                return;
              const entity = step.entityRef;
              if (
                step.operation === 'create' &&
                (id === 'FM15' ||
                  hasAmount(
                    graph,
                    entity,
                    result.data ?? {},
                    id === 'FM08' ? 3900 : 8000,
                  ) ||
                  (id === 'FM01' && declaredPrice(graph, entity, 8000)))
              )
                created.set(result.id, entity);
              if (!target || created.get(target.id) !== entity) return;
              if (
                id === 'FM08'
                  ? step.operation === 'update' &&
                    hasAmount(graph, entity, result.data ?? {}, 4900)
                  : step.operation === 'read' && step.scope === 'public'
              )
                matched = true;
            },
          });
          return matched;
        }),
        id === 'FM08'
          ? 'no verified change from CNY 39 to 49 on the same resource'
          : 'no public read of the created item',
      );
      break;
    case 'FM03':
      check(!offers.length, 'invented negotiation before a direct sale');
      break;
    case 'FM11':
    case 'FM12':
      check(
        domains.some(
          (s) =>
            s.operation === 'create' &&
            Object.keys(s.values ?? {}).length &&
            graph
              .attributesOf(s.entityRef)
              .some((a) => !price.test(a.name) && s.values?.[a.name] != null),
        ),
        'expected a populated resource creation',
      );
      break;
    case 'FM13':
      check(
        domains.some((s) => s.operation === 'create') &&
          confirmations.length &&
          issues.some((s) => Object.keys(s.uses ?? {}).length),
        'no submitted article linked to fulfillment',
      );
      break;
    case 'FM14':
      check(
        hasDelivery() &&
          money.length >= 2 &&
          things.some(
            (t) =>
              t.category === 'participant' &&
              t.access?.some(
                (a) =>
                  a.operation === 'read' &&
                  'entitlementTypeRef' in a &&
                  domains.some(
                    (s) =>
                      s.operation === 'create' &&
                      s.entityRef === a.entitlementTypeRef,
                  ),
              ) &&
              !t.access.some(
                (a) => a.operation === 'read' && a.scope === 'public',
              ),
          ),
        'missing entitlement-based authorization or payment-backed delivery',
      );
      break;
    case 'FM16':
      check(hasDelivery(), 'missing request → resource → delivery proof');
      break;
    case 'FM17':
      check(
        savedFlows(document).some(({ ofKind, linked }) =>
          ofKind('contract').some((o) => {
            const periods = ofKind('fulfillment_request').filter(
              (r) =>
                linked(r, o) &&
                ofKind('fulfillment_confirmation').some((c) => linked(c, r)),
            );
            return new Set(periods.map((r) => r.asOf?.slice(0, 7))).size >= 2;
          }),
        ),
        'no independent periods on this agreement',
      );
      break;
    case 'FM18':
      check(
        savedFlows(document).some(({ ofKind, linked, values }) =>
          ofKind('fulfillment_request').some((b) =>
            ofKind('fulfillment_confirmation').some(
              (p) =>
                linked(p, b) &&
                p.actorRef !== b.actorRef &&
                ofKind('fulfillment_confirmation').some(
                  (r) =>
                    linked(r, p) &&
                    r.actorRef === b.actorRef &&
                    Date.parse(r.asOf ?? '') > Date.parse(p.asOf ?? '') &&
                    [b, p, r].every((s) =>
                      hasAmount(
                        graph,
                        s.workObjectRef,
                        values(s),
                        9000,
                        /amount|paid|received|due|实收|实付|应付|金额/iu,
                      ),
                    ),
                ),
            ),
          ),
        ),
        'billing, transfer and later receipt must identify the same CNY 90',
      );
      break;
    case 'FM20':
    case 'TR08':
      check(
        savedFlows(document).some(({ main, values }) =>
          main.steps.some((s) =>
            graph
              .attributesOf(s.workObjectRef)
              .some(
                (a) =>
                  a.source?.kind === 'capability-output' &&
                  graph.getEntity(a.source.roleRef)?.kind === 'third_party' &&
                  (id === 'TR08'
                    ? minorUnits(a, values(s)[a.name]) === 10000
                    : values(s)[a.name] != null),
              ),
          ),
        ),
        'no exercised external capability boundary',
      );
      break;
    case 'FM21':
      check(
        contracts.length >= 2 &&
          savedFlows(document).some(({ main, linked }) =>
            main.steps.some((s) =>
              main.steps.some((p) => {
                const target = graph.getEntity(s.workObjectRef);
                const origin = graph.getEntity(p.workObjectRef);
                return (
                  linked(s, p) &&
                  target?.category === 'evidence' &&
                  origin?.kind === 'fulfillment_confirmation' &&
                  target.contextRef !== origin.contextRef
                );
              }),
            ),
          ),
        'cross-contract confirmation is not consumed',
      );
      break;
    case 'FM22':
    case 'FM23':
      check(
        confirmations.length >= 2 && money.length && linkedPair(),
        'missing hand-off, receipt or financial consequence',
      );
      break;
    case 'FM24':
      failures.push(
        ...fulfillmentTopologyIssues(document, { minCompensationPairs: 1 }),
      );
      break;
    case 'HP05':
      check(
        lockedCatalog(document),
        'two differently priced historical snapshots must feed distinct applications settled together',
      );
      break;
  }
  return failures;
}
