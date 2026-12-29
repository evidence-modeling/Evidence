import { isDeepStrictEqual } from 'node:util';
import { rehearseStory } from '@evidence/fulfillment';
import {
  createDomainGraph,
  resolveStory,
  storySources,
} from '@evidence/model-core';
import {
  expectedStoryRejectionStatus,
  isTimestampText,
  type BusinessStory,
  type DomainModelDocument,
  type DomainStory,
  type FulfillmentStory,
} from '@evidence/schema';
import { shift } from './businessClock.js';
import type { CaseChecks } from './caseChecks.js';
import { replayPrefix, type ReplayFinding } from './replayPrefix.js';

type Check = NonNullable<CaseChecks['storyBoundary']>;
type Action = {
  scene: Exclude<BusinessStory['scenes'][number], { kind: 'narrative' }>;
  step: DomainStory['steps'][number] | FulfillmentStory['steps'][number];
};

// Match observable operations, not generated IDs, activity labels or tool order.
const expected: Record<Check['scenario'], string[]> = {
  publicDetail: ['public read'],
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
function consumes({ scene, step }: Action, prior: Action) {
  const refs = [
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
) {
  const story = resolveStory(document, scene.storyRef);
  const quote = story.steps.find(
    ({ ref }) => ref === `${scene.storyRef}#${step.id}`,
  );
  if (!quote || !isTimestampText(quote.asOf)) return false;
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
  if (check.scenario === 'quotation' || check.scenario === 'grantAccess')
    return;
  const added = document.businessStories?.filter(
    (story) => !before.businessStories?.some((s) => s.id === story.id),
  );
  if (added?.length !== 1) return;
  const [story] = added;
  if (story.provenance !== 'simulation') return;
  const replay = rehearseStory(document, {
    storyId: story.id,
    kind: 'business',
  });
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
  const initial = storySources(before);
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
  const business = additions(initial.businessStories, saved.businessStories);
  const domains = additions(initial.domainStories, saved.domainStories);
  const fulfillments = additions(
    initial.fulfillmentStories,
    saved.fulfillmentStories,
  );
  const entities = additions(before.entities, document.entities);
  const rules = additions(before.rules, document.rules);
  const edges = additions(before.relationships, document.relationships);
  if (
    (check.scenario === 'narrative' || check.scenario === 'orderLookup') &&
    (entities.length || rules.length || edges.length)
  )
    report('invented graph changes');
  if (
    check.scenario !== 'quotation' &&
    entities.some(
      ({ kind }) =>
        kind === 'pre_contract' || kind === 'rfp' || kind === 'proposal',
    )
  )
    report('unexpected negotiation');
  if (
    check.scenario !== 'quotation' &&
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

  const [story] = business;
  if (!story) {
    report('no new business story', 'missing');
    return findings;
  }
  if (business.length !== 1) report('expected one complete story');
  const types = new Map(document.entities.map((entity) => [entity.id, entity]));
  const actions: Action[] = [];
  const sequence: string[] = [];
  const issued = new Set<string>();
  const unused = new Set([...domains, ...fulfillments]);
  for (const scene of story.scenes) {
    if (scene.kind === 'narrative') {
      if ('narrative' in check && scene.text.includes(check.narrative))
        sequence.push('narrative');
      continue;
    }
    const systems =
      scene.kind === 'domain' ? saved.domainStories : saved.fulfillmentStories;
    const source = systems.find(({ id }) => id === scene.storyRef);
    if (!source) {
      report(`missing source ${scene.storyRef}`, 'missing');
      continue;
    }
    unused.delete(source);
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
  if (unused.size)
    report('new system story not composed into the business story');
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
        if (!correctQuotationWindow(document, actions[1]!, check.hours))
          report(`proposal must expire ${check.hours} hours after submission`);
      } catch (error) {
        report(`cannot replay proposal: ${String(error)}`, 'uncertain');
      }
      break;
    case 'grantAccess': {
      const [contract, bill, payment, receipt, request, grant, confirmation] =
        actions;
      const pairs = createDomainGraph(document).fulfillmentPairs();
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
      break;
    }
  }
  return findings;
}
