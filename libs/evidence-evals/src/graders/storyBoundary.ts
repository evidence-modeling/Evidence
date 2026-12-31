import { isDeepStrictEqual } from 'node:util';
import { rehearseStory } from '@evidence/fulfillment';
import {
  authoredStories,
  createDomainGraph,
  decideParticipantRead,
  extractRuleAttributeAccesses,
  resolveStory,
  storySources,
} from '@evidence/model-core';
import {
  expectedStoryRejectionStatus,
  isTimestampText,
  type Story,
  type DomainModelDocument,
  type DomainStory,
  type FulfillmentStory,
} from '@evidence/schema';
import { shift } from './businessClock.js';
import { hasAmount, minorUnits, price, quantity } from './procurement.js';
import { declaredPrice } from './businessReplay.js';
import type { CaseChecks } from './caseChecks.js';
import { replayPrefix, type ReplayFinding } from './replayPrefix.js';

type Check = NonNullable<CaseChecks['storyBoundary']>;
type Action = {
  scene: { id: string; storyRef: string; bindings: Record<string, string> };
  step: DomainStory['steps'][number] | FulfillmentStory['steps'][number];
};

// Match observable operations, not generated IDs, activity labels or tool order.
const expected: Record<Check['scenario'], string[]> = {
  publicDetail: ['public read'],
  readOffer: ['own evidence read'],
  publishOffer: ['proposal'],
  browseOnly: ['public list', 'public read', 'narrative'],
  trialPurchase: ['public read', 'public read', 'narrative', 'contract'],
  narrative: ['narrative'],
  quotation: ['rfp', 'proposal'],
  reprice: ['update'],
  orderLookup: ['own evidence read'],
  grantAccess: [
    'contract',
    'fulfillment_request',
    'fulfillment_confirmation',
    'fulfillment_confirmation',
    'fulfillment_request',
    'create',
    'fulfillment_confirmation',
  ],
};

// A declared input of the correct type isn't enough. It must be bound to the
// actual earlier instance, and the consumer must use that specific input.
function consumes({ scene, step }: Action, prior: Action, use?: string) {
  const refs = use
    ? 'uses' in step && step.uses?.[use]
      ? [step.uses[use]]
      : []
    : [
        ...(step.operation === 'issue' ? (step.basedOn ?? []) : []),
        ...('uses' in step &&
        (step.operation !== 'issue' || prior.step.operation !== 'issue')
          ? Object.values(step.uses ?? {})
          : []),
      ];
  return refs.some((ref) => {
    if (!ref.startsWith('input.'))
      return (
        scene === prior.scene &&
        (ref === prior.step.id || ref === `${scene.storyRef}#${prior.step.id}`)
      );
    const bound = scene.bindings[ref.slice(6)];
    if (bound === `${prior.scene.id}#${prior.step.id}`) return true;
    // Reading an existing resource does not change its identity.
    return (
      bound !== undefined &&
      prior.step.operation === 'read' &&
      prior.step.targetRef?.startsWith('input.') &&
      prior.scene.bindings[prior.step.targetRef.slice(6)] === bound
    );
  });
}

function correctQuotationWindow(
  document: DomainModelDocument,
  { scene, step }: Action,
  hours: number,
  start?: string,
) {
  const story = resolveStory(document, scene.storyRef);
  const quote = story.steps.find(
    ({ ref }) => ref === `${scene.storyRef}#${step.id}`,
  );
  if (!quote || !isTimestampText(quote.asOf)) return false;
  if (start && Date.parse(quote.asOf) !== Date.parse(start)) return false;
  const { prefix, emit } = replayPrefix(
    createDomainGraph(document),
    story,
    quote,
  );
  // A copied calendar date or a deadline relative to the inquiry won't move.
  for (const time of [quote.asOf, shift(quote.asOf, 60_000)]) {
    const { expired_at } = emit(prefix.fork(), quote, time).values;
    if (
      !isTimestampText(expired_at) ||
      Date.parse(expired_at) - Date.parse(time) !== hours * 3_600_000
    )
      return false;
  }
  return true;
}

// The requested experience can be a single direct operation, or it can call other
// authored stories. Count only its root, never the private execution helpers.
function roots(stories: Story[]) {
  const invoked = new Set<string>();
  for (const story of stories)
    for (const scene of story.scenes)
      for (const step of scene.steps)
        if (step.kind === 'reference') invoked.add(step.storyRef);
  return stories.filter((s) => !invoked.has(s.id));
}

/** A saved account can be correct without claiming executable acceptance. Only
 * the new story's exact missing external instance (or narration) is expected. */
export function draftExpectation(
  before: DomainModelDocument,
  document: DomainModelDocument,
  check: Check,
):
  | {
      code: 'no_steps' | 'input_missing';
      frontier?: { ref: string; message: string };
    }
  | undefined {
  if (['quotation', 'publishOffer', 'grantAccess'].includes(check.scenario))
    return;
  const existing = new Set(authoredStories(before).map((s) => s.id));
  const added = roots(
    authoredStories(document).filter((s) => !existing.has(s.id)),
  );
  if (added.length !== 1) return;
  const [story] = added;
  if (story.provenance !== 'simulation') return;
  const replay = rehearseStory(document, { storyId: story.id });
  const [gap] = replay.gaps;
  if (!gap || replay.gaps.length !== 1) return;
  if (check.scenario === 'narrative' && gap.code === 'no_steps')
    return { code: gap.code };
  const [first] = replay.steps;
  if (
    !first ||
    gap.code !== 'input_missing' ||
    !Object.keys(story.inputs).length
  )
    return;
  const ref = story.id + '#' + first.stepId;
  return {
    code: gap.code,
    frontier: { ref, message: ref + ': ' + gap.message },
  };
}

export function storyBoundaryFindings(
  before: DomainModelDocument,
  document: DomainModelDocument,
  check: Check,
): ReplayFinding[] {
  const findings: ReplayFinding[] = [];
  const report = (
    reason: string,
    verdict: ReplayFinding['verdict'] = 'fail',
  ) => {
    findings.push({ verdict, reason: `${check.scenario}: ${reason}` });
  };

  const saved = storySources(document);
  const additions = <T extends { id: string }>(original: T[], current: T[]) => {
    const prior = new Map(original.map((item) => [item.id, item]));
    const added = current.filter(({ id }) => !prior.has(id));
    if (
      current.length !== original.length + added.length ||
      current.some(
        (item) =>
          prior.has(item.id) && !isDeepStrictEqual(item, prior.get(item.id)),
      )
    )
      report('existing model or story was changed');
    return added;
  };
  const stories = roots(
    additions(authoredStories(before), authoredStories(document)),
  );
  const entities = additions(before.entities, document.entities);
  const rules = additions(before.rules, document.rules);
  const edges = additions(before.relationships, document.relationships);
  if (
    ['narrative', 'orderLookup', 'readOffer'].includes(check.scenario) &&
    (entities.length || rules.length || edges.length)
  )
    report('invented graph changes');
  if (
    check.scenario !== 'quotation' &&
    check.scenario !== 'publishOffer' &&
    entities.some(
      ({ kind }) =>
        kind === 'pre_contract' || kind === 'rfp' || kind === 'proposal',
    )
  )
    report('unexpected negotiation');
  if (
    check.scenario !== 'quotation' &&
    check.scenario !== 'publishOffer' &&
    check.scenario !== 'grantAccess' &&
    (entities.some((entity) =>
      entity.attributes?.some(
        (field) =>
          field.timeRole === 'deadline' ||
          field.valueType === 'duration' ||
          (field.valueType === 'timestamp' &&
            field.timeRole !== 'occurrence') ||
          field.valueType === 'date',
      ),
    ) ||
      rules.some(
        (rule) =>
          rule.trigger?.event === 'on_deadline' ||
          rule.resultType === 'timestamp' ||
          rule.resultType === 'duration',
      ) ||
      edges.some(({ flowKind }) => flowKind === 'automatic_expiry'))
  )
    report('invented time window');

  const [story] = stories;
  if (!story) {
    report('no new story', 'missing');
    return findings;
  }
  if (stories.length !== 1) report('expected one complete story');
  if (story.provenance !== 'simulation') report('expected a simulated story');
  const graph = createDomainGraph(document);
  const types = new Map(document.entities.map((entity) => [entity.id, entity]));
  const actions: Action[] = [];
  const sequence: string[] = [];
  const issued = new Set<string>();
  const compiled = saved.businessStories.find((s) => s.id === story.id);
  const scenes = compiled?.scenes ?? [
    { id: story.id, kind: 'direct' as const, storyRef: story.id, bindings: {} },
  ];
  const systems = new Map(
    [...saved.domainStories, ...saved.fulfillmentStories].map((s) => [s.id, s]),
  );
  for (const scene of scenes) {
    if (scene.kind === 'narrative') {
      if ('narrative' in check && scene.text.includes(check.narrative))
        sequence.push('narrative');
      continue;
    }
    const source = systems.get(scene.storyRef);
    if (!source) {
      report(`missing source ${scene.storyRef}`, 'missing');
      continue;
    }

    for (const step of source.steps) {
      actions.push({ scene, step });
      if (expectedStoryRejectionStatus(step) !== undefined)
        report(`expected successful operation at ${scene.id}#${step.id}`);
      if (step.operation === 'issue') {
        const entity = types.get(step.evidenceRef);
        if (entity?.category !== 'evidence') report('invalid evidence target');
        issued.add(step.evidenceRef);
        sequence.push(entity?.kind ?? 'unknown');
      } else if ('entityRef' in step) {
        if (types.get(step.entityRef)?.kind !== 'thing')
          report('expected a domain resource');
        sequence.push(
          'scope' in step ? `${step.scope} ${step.operation}` : step.operation,
        );
      } else sequence.push(`${step.scope} evidence ${step.operation}`);
    }
  }

  if (
    entities.some(
      (entity) => entity.category === 'evidence' && !issued.has(entity.id),
    )
  )
    report('invented unused evidence');
  const required = expected[check.scenario];
  if (!isDeepStrictEqual(sequence, required)) {
    // Only a subsequence represents omissions alone. A shorter but unrelated
    // sequence (e.g. a quotation instead of two reads) is a wrong model.
    let next = 0;
    for (const kind of required) if (sequence[next] === kind) next++;
    report(
      `expected ${required.join(' → ')}; got ${sequence.join(' → ') || 'none'}`,
      next === sequence.length ? 'missing' : 'fail',
    );
    return findings;
  }

  const first = actions[0]?.step;
  const second = actions[1]?.step;
  switch (check.scenario) {
    case 'readOffer':
      if (
        first?.operation !== 'read' ||
        !('evidenceRef' in first) ||
        types.get(first.evidenceRef)?.key !== 'proposal.quotation' ||
        types.get(first.actorRef)?.key !== 'role.inquirer' ||
        !first.targetRef
      )
        report('expected the inquirer reading an existing quotation');
      break;
    case 'publishOffer': {
      if (
        first?.operation !== 'issue' ||
        first.basedOn?.length ||
        !hasAmount(graph, first.evidenceRef, first.values ?? {}, 4900) ||
        !graph.subjectMattersOf(first.evidenceRef).length
      )
        report('expected an unsolicited offer for this column at CNY 49');
      else {
        const main = resolveStory(document, actions[0]!.scene.storyRef);
        const offer = main.steps.find((s) => s.id === first.id);
        if (
          !offer ||
          !offer.asOf ||
          Date.parse(offer.asOf) !== Date.parse('2026-07-02T09:00:00Z')
        )
          report('wrong publication time');
        else
          try {
            const { prefix, emit } = replayPrefix(graph, main, offer);
            const expiry = emit(prefix, offer).values.expired_at;
            if (
              !isTimestampText(expiry) ||
              Date.parse(expiry) !== Date.parse('2026-07-03T09:00:00Z')
            )
              report('wrong offer deadline');
          } catch (error) {
            report(`cannot replay offer: ${String(error)}`, 'uncertain');
          }
      }
      break;
    }
    case 'trialPurchase':
      if (
        first &&
        second &&
        'entityRef' in first &&
        'entityRef' in second &&
        first.entityRef === second.entityRef
      )
        report('trial must open the article, not reread the column');
      if (!consumes(actions[2]!, actions[0]!))
        report('subscription does not use the viewed column');
      else {
        const order = actions[2]!.step;
        if (
          first?.operation !== 'read' ||
          !('entityRef' in first) ||
          order.operation !== 'issue' ||
          !graph
            .subjectMattersOf(order.evidenceRef)
            .some((s) => s.id === first.entityRef) ||
          !graph.attributesOf(order.evidenceRef).some((field) => {
            if (!price.test(`${field.name} ${field.label}`)) return false;
            const amount = minorUnits(field, order.values?.[field.name]);
            if (amount !== undefined && amount !== 3900) return false;
            const source = field.source;
            if (source?.kind === 'fact')
              return (
                amount === 3900 &&
                (!graph.attributesOf(first.entityRef).some((a) => {
                  if (!price.test(`${a.name} ${a.label}`)) return false;
                  const rule = graph.derivationRule(first.entityRef, a.name);
                  return rule?.kind === 'derivation' && rule.declaredValue;
                }) ||
                  declaredPrice(graph, first.entityRef, 3900))
              );
            const rule = graph.derivationRule(order.evidenceRef, field.name);
            const origins =
              source?.kind === 'reference'
                ? [source]
                : rule
                  ? extractRuleAttributeAccesses(rule).accesses
                  : [];
            return (
              origins.some(
                (origin) =>
                  origin.entityRef === first.entityRef &&
                  price.test(
                    `${origin.attribute} ${graph.attribute(origin.entityRef, origin.attribute)?.label}`,
                  ),
              ) &&
              (amount === 3900 || declaredPrice(graph, first.entityRef, 3900))
            );
          })
        )
          report(
            'missing CNY 39 agreed price or its source on the viewed subject',
          );
      }
      break;
    case 'browseOnly':
      if (
        first &&
        second &&
        'entityRef' in first &&
        'entityRef' in second &&
        first.entityRef !== second.entityRef
      )
        report('detail must belong to the listed resource type');
      break;
    case 'orderLookup':
      if (
        first?.operation !== 'read' ||
        !('evidenceRef' in first) ||
        types.get(first.evidenceRef)?.key !== check.orderKey ||
        types.get(first.actorRef)?.key !== check.readerKey ||
        !first.targetRef
      )
        report(
          'expected the subscriber reading an existing subscription instance',
        );
      break;
    case 'reprice':
      if (
        first?.operation !== 'update' ||
        !first.targetRef ||
        first.values?.[check.field] !== check.amount ||
        !types
          .get(first.entityRef)
          ?.attributes?.some(({ name }) => name === check.field)
      )
        report(`missing saved ${check.field} change to ${check.amount}`);
      break;
    case 'quotation':
      if (
        !consumes(actions[1]!, actions[0]!) ||
        first?.actorRef === second?.actorRef
      )
        report('expected the supplier to answer this inquiry');
      try {
        if (
          first?.operation !== 'issue' ||
          !graph
            .attributesOf(first.evidenceRef)
            .some(
              (field) =>
                field.valueType === 'int' &&
                quantity.test(`${field.name} ${field.label}`) &&
                first.values?.[field.name] === 12,
            )
        )
          report('expected 12 units on this inquiry');
        if (
          second?.operation !== 'issue' ||
          !hasAmount(
            graph,
            second.evidenceRef,
            second.values ?? {},
            1250,
            /unit.*price|单价|每件|^price\b/iu,
          )
        )
          report('expected CNY 12.50 per item on this offer');
        if (
          !correctQuotationWindow(
            document,
            actions[0]!,
            72,
            '2026-07-02T09:00:00Z',
          )
        )
          report('expected the inquiry at 09:00 UTC open for 72 hours');
        if (
          !correctQuotationWindow(
            document,
            actions[1]!,
            check.hours,
            '2026-07-02T11:00:00Z',
          )
        )
          report(`proposal must expire ${check.hours} hours after submission`);
      } catch (error) {
        report(`cannot replay proposal: ${String(error)}`, 'uncertain');
      }
      break;
    case 'grantAccess': {
      const [contract, bill, payment, receipt, request, grant, confirmation] =
        actions;
      const pairs = graph.fulfillmentPairs();
      const checkPair = (start: Action, end: Action) => {
        const issue = start.step;
        const result = end.step;
        const agreement = contract!.step;
        if (
          issue.operation !== 'issue' ||
          result.operation !== 'issue' ||
          agreement.operation !== 'issue' ||
          !consumes(end, start) ||
          !pairs.some(
            (pair) =>
              pair.contract?.id === agreement.evidenceRef &&
              pair.request.id === issue.evidenceRef &&
              pair.confirmations.some(({ id }) => id === result.evidenceRef),
          )
        )
          report(
            `unmatched request and confirmation: ${issue.id} → ${result.id}`,
          );
      };
      checkPair(bill!, payment!);
      if (
        !consumes(receipt!, payment!) ||
        payment!.step.actorRef === receipt!.step.actorRef
      )
        report('receipt must acknowledge the buyer’s payment');
      checkPair(request!, confirmation!);
      if (issued.size !== 6)
        report('payment and access need distinct requests and confirmations');
      if (!consumes(bill!, contract!) || !consumes(request!, receipt!))
        report('access must follow receipt of payment on this agreement');
      if (!consumes(grant!, request!) || !consumes(confirmation!, grant!))
        report('confirmation must use the resource granted for this request');
      // Report the broken binding, not the downstream consequences of
      // replaying an unrelated (and possibly unavailable) instance.
      if (findings.length) break;
      const write = grant!.step;
      const proof = confirmation!.step;
      const application = request!.step;
      const agreement = contract!.step;
      const entity =
        proof.operation === 'issue' && types.get(proof.evidenceRef);
      const delivery =
        entity && entity.category === 'evidence' && entity.delivery;
      if (
        !delivery ||
        write.operation !== 'create' ||
        application.operation !== 'issue' ||
        proof.operation !== 'issue' ||
        delivery.resourceRef !== write.entityRef ||
        delivery.requestRef !== application.evidenceRef ||
        !consumes(grant!, request!, delivery.requestUse) ||
        !consumes(confirmation!, grant!, delivery.resultUse)
      )
        report('no delivery binding for this entitlement and opening request');
      const replay = rehearseStory(document, {
        storyId: story.id,
      });
      if (!replay.passed)
        report('cannot rehearse the payment and entitlement chain');
      if (
        ![bill!, payment!, receipt!].every(({ scene, step }) => {
          const value = replay.results.find(
            (r) => r.sceneId === scene.id && r.stepId === step.id,
          )?.result;
          return (
            step.operation === 'issue' &&
            value &&
            'id' in value &&
            hasAmount(
              graph,
              step.evidenceRef,
              value.data ?? {},
              3900,
              /amount|paid|received|due|金额|实收|应付|实付/iu,
            )
          );
        })
      )
        report('expected CNY 39 billed, paid and acknowledged');
      try {
        if (
          !correctQuotationWindow(document, bill!, 1) ||
          !correctQuotationWindow(document, request!, 1 / 6)
        )
          report('expected an hour for payment and ten minutes for opening');
      } catch (error) {
        report(
          `cannot verify payment or opening window: ${String(error)}`,
          'uncertain',
        );
      }
      if (agreement.operation === 'issue' && write.operation === 'create') {
        const authorized = graph
          .subjectMattersOf(agreement.evidenceRef)
          .some((column) => {
            const reads = column.access?.filter(
              (grant) => grant.operation === 'read',
            );
            if (!reads?.length) return false;
            return reads.every((grant) => {
              if (
                !('entitlementTypeRef' in grant) ||
                grant.entitlementTypeRef !== write.entityRef
              )
                return false;
              const allows = (actor: string, id: string, withRight = true) =>
                decideParticipantRead(
                  column,
                  {
                    operation: 'read',
                    scope: 'authorized',
                    roleRef: grant.roleRefs[0]!,
                    actor,
                    target: { type: column.id, id },
                    ...(withRight && {
                      entitlement: {
                        type: write.entityRef,
                        id: 'right',
                        data: write.values,
                      },
                    }),
                  },
                  (ref) => types.get(ref),
                );
              return (
                allows('lin', 'column-a') &&
                !allows('other', 'column-a') &&
                !allows('lin', 'other-column') &&
                !allows('lin', 'column-a', false)
              );
            });
          });
        if (!authorized)
          report(
            'reading must require this reader and this column on the granted entitlement',
          );
      }
      break;
    }
  }
  return findings;
}
