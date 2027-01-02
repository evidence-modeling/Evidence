import { instance, replayBusiness } from './replayBusiness.js';
import {
  createDomainGraph,
  isEvidenceCreation,
  selectStoryPlans,
  storyTarget,
} from '@evidence/model-core';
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
  'FM26',
  'FM27',
  'FM28',
  'TR07',
  'TR08',
  'HP05',
  'SE05',
]);
export type BusinessId = z.infer<typeof businessId>;

export function businessIssues(id: BusinessId, document: DomainModelDocument) {
  const replays = replayBusiness(document);
  const failures = simulationIssues(document, replays);
  const graph = createDomainGraph(document);
  const operations = selectStoryPlans(document, { rootsOnly: true }).flatMap(
    (plan) => plan.rows.map(({ step }) => step),
  );
  const domains = operations.filter((step) => step.objectKind === 'resource');
  const evidence = operations.filter(isEvidenceCreation);
  const requests = evidence.filter((s) =>
    isFulfillmentRequest(graph.getEntity(s.objectRef)),
  );
  const contracts = document.entities.filter(isContractEntity);
  const definitions = graph.fulfillmentDefinitions();
  const third = document.entities.filter(
    (e) => e.category === 'role' && e.kind === 'third_party',
  );
  const things = document.entities.filter((e) => e.kind === 'thing');
  const offers = document.entities.filter((e) => e.kind === 'proposal');
  const asks = document.entities.filter((e) => e.kind === 'rfp');
  const confirmations = evidence.filter(
    (s) => graph.getEntity(s.objectRef)?.kind === 'fulfillment_confirmation',
  );
  const money = evidence.filter((s) =>
    graph
      .attributesOf(s.objectRef)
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
      evidence.some((s) => s.objectRef === r.target?.entityRef),
  );
  const check = (ok: unknown, reason: string) => {
    if (!ok) failures.push(`${id}: ${reason}`);
  };
  const linkedPair = () =>
    savedFlows(document, replays).some(({ ofKind, linked }) =>
      ofKind('fulfillment_request').some((r) =>
        ofKind('fulfillment_confirmation').some(
          (c) => linked(c, r) && c.actorRef !== r.actorRef,
        ),
      ),
    );
  const hasDelivery = () =>
    confirmations.some((s) => {
      const proof = graph.getEntity(s.objectRef);
      if (proof?.category !== 'evidence' || !proof.delivery) return false;
      const delivery = proof.delivery;
      return (
        s.uses?.[delivery.resultUse] &&
        requests.some((r) => r.objectRef === delivery.requestRef) &&
        domains.some(
          (op) =>
            op.operation === 'create' &&
            op.objectRef === delivery.resourceRef &&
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
            a.targetRefs.some((t) => {
              const row =
                t.stepId && storyTarget(document, t.storyId, t.stepId);
              return (
                row &&
                isEvidenceCreation(row.step) &&
                calculated.has(row.step.objectRef)
              );
            }),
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
        things.length >= 2 || definitions.length >= 2 || contracts.length >= 2,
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
          domains.length + evidence.length >= 2,
        'expected an internal review, not a sale',
      );
      if (id === 'FM25')
        check(
          derivations.length ||
            evidence.some((s) =>
              graph
                .attributesOf(s.objectRef)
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
                graph.attributesOf(s.objectRef).some((a) => a.derivedByRuleRef),
            ),
          'missing completion-rate calculation',
        );
      break;
    case 'FM01':
    case 'FM08':
    case 'FM15':
      check(
        replays.some(({ results }) => {
          const created = new Map<string, string>();
          return results.some((step) => {
            const result = instance(step);
            if (!result) return false;
            if (
              step.operation === 'create' &&
              step.objectKind === 'resource' &&
              (id === 'FM15' ||
                hasAmount(
                  graph,
                  result.type,
                  result.data ?? {},
                  id === 'FM08' ? 3900 : 8000,
                ) ||
                (id === 'FM01' && declaredPrice(graph, result.type, 8000)))
            )
              created.set(result.id, result.type);
            if (!step.target || created.get(step.target) !== result.type)
              return false;
            return id === 'FM08'
              ? step.operation === 'update' &&
                  hasAmount(graph, result.type, result.data ?? {}, 4900)
              : step.operation === 'read' && step.scope === 'public';
          });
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
              .attributesOf(s.objectRef)
              .some((a) => !price.test(a.name) && s.values?.[a.name] != null),
        ),
        'expected a populated resource creation',
      );
      break;
    case 'FM13':
      check(
        domains.some((s) => s.operation === 'create') &&
          confirmations.length &&
          evidence.some((s) => Object.keys(s.uses ?? {}).length),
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
                      s.objectRef === a.entitlementTypeRef,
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
        savedFlows(document, replays).some(({ ofKind, linked }) =>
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
        savedFlows(document, replays).some(({ ofKind, linked, values }) =>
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
                        s.objectRef,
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
        savedFlows(document, replays).some(({ main, values }) =>
          main.steps.some((s) =>
            graph
              .attributesOf(s.objectRef)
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
          savedFlows(document, replays).some(({ main, linked }) =>
            main.steps.some((s) =>
              main.steps.some((p) => {
                const target = graph.getEntity(s.objectRef);
                const origin = graph.getEntity(p.objectRef);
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
    case 'FM26': {
      const steps = replays.flatMap((r) => r.results);
      const [create, update] = steps;
      const original = create && instance(create);
      const revised = update && instance(update);
      check(
        replays.length === 1 &&
          steps.length === 2 &&
          !contracts.length &&
          create?.operation === 'create' &&
          create.objectKind === 'resource' &&
          update?.operation === 'update' &&
          original &&
          revised &&
          original.id === update.target &&
          revised.id === original.id &&
          Object.entries(original.data ?? {}).some(
            ([key, value]) => value === 12 && revised.data?.[key] === 9,
          ),
        'expected stock 12 → 9 on one stored instance',
      );
      break;
    }
    case 'FM27': {
      const steps = replays.flatMap((r) => r.results);
      const [query] = steps;
      check(
        steps.length === 1 &&
          !contracts.length &&
          query?.operation === 'list' &&
          query.scope === 'public' &&
          query.status === 200 &&
          Array.isArray(query.result),
        'expected only a successful public collection query',
      );
      break;
    }
    case 'FM28':
      check(
        replays.some(({ results }) =>
          results.some((receipt) => {
            const proof = instance(receipt);
            const entity = proof && graph.getEntity(proof.type);
            const delivery = entity?.category === 'evidence' && entity.delivery;
            if (
              !delivery ||
              receipt.operation !== 'create' ||
              receipt.objectKind !== 'evidence'
            )
              return false;
            return results.some((write) => {
              const resource = instance(write);
              const request = write.uses?.[delivery.requestUse];
              return (
                write.operation === 'create' &&
                write.objectKind === 'resource' &&
                resource?.type === delivery.resourceRef &&
                receipt.uses?.[delivery.resultUse] === resource.id &&
                request &&
                receipt.parentInstanceIds?.includes(request) &&
                results.some((r) => {
                  const application = instance(r);
                  return (
                    r.operation === 'create' &&
                    r.objectKind === 'evidence' &&
                    application?.type === delivery.requestRef &&
                    application.id === request
                  );
                })
              );
            });
          }),
        ),
        'delivery must consume the actual resource created for this request',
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
