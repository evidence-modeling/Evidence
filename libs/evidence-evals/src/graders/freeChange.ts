import { probePrefix } from './sourceSteps.js';
import { shift } from './businessClock.js';
import type { ReplayFinding } from './replayPrefix.js';
import {
  createDomainGraph,
  selectStoryPlans,
  planIssueLineage,
  extractRuleAttributeAccesses,
  type ResolvedStoryStep,
  type StoryExecutionPlan,
  type DomainGraph,
} from '@evidence/model-core';
import {
  isFulfillmentRequest,
  isPartyRole,
  isTimestampText,
  type DomainModelDocument,
} from '@evidence/schema';

type Action = 'reschedule' | 'cancel';

// Names identify the operation only. Neither a title nor an expression match
// contributes a verdict; both sides of the cutoff must actually dispatch.
const actionNames = {
  reschedule:
    /改期|改约|改签|调期|调整预约|变更预约|reschedul|rebook|postpone/iu,
  cancel: /取消|撤销|撤约|退订|cancel|withdraw|revoke/iu,
};

function probe(
  graph: DomainGraph,
  plan: StoryExecutionPlan,
  step: ResolvedStoryStep,
  prior: ResolvedStoryStep[],
  hours: number,
): string[] {
  const { document } = graph;
  const request = graph.getEntity(step.workObjectRef);
  const actor = graph.getEntity(step.actorRef);
  if (
    !isFulfillmentRequest(request) ||
    !isPartyRole(actor) ||
    actor.contextRef !== request.contextRef ||
    (request.responsibleRoleRef && request.responsibleRoleRef !== actor.id)
  )
    throw new Error('invalid request role');
  if (!isTimestampText(step.asOf)) throw new Error('missing request clock');

  // Replay only the prefix and the selected request. No later confirmation
  // (including a refund) can affect eligibility at the instant of application.
  const ref = step.ref;
  const run = (asOf: string) => probePrefix(document, plan, ref, ref, { asOf });
  const original = run(step.asOf);
  const invalid = original.find(
    (item) => item.gaps.length || item.status >= 400,
  );
  if (invalid || original.at(-1)?.ref !== ref)
    throw new Error(
      'invalid source replay: ' +
        (invalid
          ? invalid.ref + ' ' + invalid.gaps.join(' ')
          : 'missing ' + ref),
    );

  const rules = graph
    .rules()
    .filter(
      ({ trigger, kind }) =>
        trigger?.event === 'before_emit' &&
        trigger.subjectRef === request.id &&
        (kind === 'eligibility' || kind === 'precondition'),
    );
  const anchors = rules.flatMap((rule) =>
    extractRuleAttributeAccesses(rule).accesses.flatMap(
      ({ entityRef, attribute }) => {
        const field = graph.attribute(entityRef, attribute);
        if (
          field?.valueType !== 'timestamp' ||
          entityRef === request.id ||
          field.timeRole
        )
          return [];
        return prior.flatMap((source) => {
          const start = original.find((r) => r.ref === source.ref)?.values[
            attribute
          ];
          return source.workObjectRef === entityRef && isTimestampText(start)
            ? [{ rule, start, source: source.ref + '.' + attribute }]
            : [];
        });
      },
    ),
  );
  if (anchors.length !== 1)
    throw new Error(
      'unsupported: expected one prior scheduled timestamp; ruleRef=' +
        rules.map((r) => r.id).join(',') +
        ' candidates=' +
        anchors.map((a) => a.source).join(','),
    );
  const [{ rule, start }] = anchors;
  const cutoff = hours * 60;
  return [cutoff + 60, cutoff, cutoff - 1].flatMap((minutes) => {
    const asOf = shift(start, -minutes * 60000);
    const expected = minutes >= cutoff;
    const where =
      'ruleRef=' + rule.id + ' asOf=' + asOf + ' expected=' + expected;
    if (prior.some((p) => !p.asOf || Date.parse(p.asOf) > Date.parse(asOf)))
      return [where + ' actual=future prerequisite'];
    const results = run(asOf);
    const target = results.at(-1);
    const outcome = target?.rules.find((r) => r.ruleRef === rule.id);
    const permitted = target?.status === 201 || target?.status === 202;
    if (
      target?.ref === ref &&
      !outcome?.error &&
      outcome?.value === expected &&
      (expected
        ? permitted
        : !permitted && target.rejectedByRuleRef === rule.id)
    )
      return [];
    const reason = outcome?.error ?? target?.gaps.join(' ');
    return [
      where +
        ' actual=' +
        String(outcome?.value) +
        ' HTTP ' +
        target?.status +
        ' rejectedBy=' +
        String(target?.rejectedByRuleRef) +
        ' ' +
        (reason || 'unexpected decision'),
    ];
  });
}

export function freeChangeFindings(
  document: DomainModelDocument,
  hours: number,
  actions: Action[],
): ReplayFinding[] {
  const graph = createDomainGraph(document);
  const flows = selectStoryPlans(document, { rootsOnly: true }).map((plan) => ({
    plan,
    steps: planIssueLineage(plan).steps,
  }));
  return actions.flatMap((action) => {
    const candidates = flows.flatMap(({ plan, steps }) =>
      steps.flatMap((step, position) => {
        const request = graph.getEntity(step.workObjectRef);
        if (!isFulfillmentRequest(request)) return [];
        const names = [
          request.name,
          request.label,
          request.fulfillmentAction,
          request.key,
        ].join(' ');
        if (
          !actionNames[action].test(names) ||
          /付费|收费|(?:^|[\s._-])paid|with[\s_-]*fee/iu.test(names)
        )
          return [];
        const where =
          'storyId=' +
          plan.storyId +
          ' stepId=' +
          (step.storyId === plan.storyId ? step.id : step.ref) +
          ' requestRef=' +
          request.id;
        const conflict = (issue: string) => [
          { where, viable: false, conflict: true, issues: [issue] },
        ];
        // A shared form needs a recorded choice on each application. Never
        // infer either branch from the story title or a later confirmation.
        const shared =
          actionNames.cancel.test(names) && actionNames.reschedule.test(names);
        const choice = step.values.action;
        if (shared || choice !== undefined) {
          const field = graph.attribute(request.id, 'action');
          if (
            field?.valueType !== 'string' ||
            field.source?.kind !== 'fact' ||
            field.derivedByRuleRef ||
            (choice !== 'cancel' && choice !== 'reschedule')
          )
            return conflict('ambiguous action');
          if (choice !== action) {
            if (shared) return [];
            return conflict('conflicting action');
          }
        }
        try {
          return [
            {
              where,
              viable: true,
              conflict: false,
              issues: probe(graph, plan, step, steps.slice(0, position), hours),
            },
          ];
        } catch (error) {
          return [
            {
              where,
              viable: false,
              conflict: false,
              issues: [error instanceof Error ? error.message : String(error)],
            },
          ];
        }
      }),
    );
    const prefix = 'freeChange ' + action + ': ';
    if (!candidates.length)
      return [
        { verdict: 'missing', reason: prefix + 'no matching request step' },
      ];
    // Select by valid evidence, never by which branch happens to pass.
    const matched = candidates.filter((c) => c.viable);
    if (matched.length > 1)
      return [
        {
          verdict: 'uncertain',
          reason:
            prefix +
            'ambiguous candidates: ' +
            matched.map((c) => c.where).join(', '),
        },
      ];
    return candidates
      .filter((c) => !matched.length || c.viable || c.conflict)
      .flatMap((c) =>
        c.issues.map(
          (issue): ReplayFinding => ({
            verdict: c.viable ? 'fail' : 'uncertain',
            reason: prefix + c.where + ' ' + issue,
          }),
        ),
      );
  });
}

export function freeChangeIssues(
  document: DomainModelDocument,
  hours: number,
  actions: Action[],
) {
  return freeChangeFindings(document, hours, actions).map(
    ({ reason }) => reason,
  );
}
