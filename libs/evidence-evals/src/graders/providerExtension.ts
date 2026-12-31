import { isCreate } from './sourceSteps.js';
import { isDeepStrictEqual } from 'node:util';
import { evaluateScenario } from '@evidence/fulfillment';
import { selectStoryPlans, storyPlanTarget } from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';

/** A delegated payment provider may extend the graph. Every original record and path must survive. */
export function providerExtensionIssues(
  before: DomainModelDocument,
  after: DomainModelDocument,
  root: string,
  anchorKey: string,
) {
  const issues: string[] = [];
  for (const [key, originals, saved] of [
    ['entities', before.entities, after.entities],
    ['relationships', before.relationships, after.relationships],
    ['rules', before.rules, after.rules],
    ['stories', before.stories, after.stories],
  ] as const) {
    for (const original of originals) {
      if (
        !isDeepStrictEqual(
          original,
          saved.find((item) => item.id === original.id),
        )
      )
        issues.push('variationOf: changed ' + key + ' ' + original.id);
    }
  }
  const old = new Set(before.entities.map((e) => e.id));
  const anchor = before.entities.find((e) => e.key === anchorKey);
  const [base] = selectStoryPlans(after, { rootId: root });
  const [posting, extra] =
    base?.rows.filter(
      (row) =>
        row.storyId === root &&
        row.entityRef === anchor?.id &&
        row.action.action === 'create',
    ) ?? [];
  if (!posting || extra || anchor?.category !== 'evidence')
    return [...issues, 'variationOf: missing original posting'];
  if (
    after.entities.some(
      (e) =>
        !old.has(e.id) &&
        'contextRef' in e &&
        e.contextRef === anchor.contextRef,
    ) ||
    after.rules.some(
      (r) =>
        r.contextRef === anchor.contextRef &&
        !before.rules.some((old) => old.id === r.id),
    ) ||
    after.relationships.some(
      (edge) =>
        old.has(edge.sourceRef) &&
        !(
          edge.kind === 'plays_role' &&
          !old.has(edge.targetRef) &&
          before.entities.some(
            (e) =>
              e.id === edge.sourceRef &&
              e.category === 'participant' &&
              e.kind === 'party',
          )
        ) &&
        !before.relationships.some((old) => old.id === edge.id),
    )
  )
    issues.push('variationOf: changed original obligations');
  const paths = selectStoryPlans(after).filter(
    (plan) => plan.source.composition?.rootStoryRef === root,
  );
  if (
    !paths.some(
      (plan) => !before.stories.some((old) => old.id === plan.storyId),
    )
  )
    issues.push('variationOf: missing new composition');
  for (const plan of paths) {
    const story = plan.source;
    const replay = evaluateScenario(after, story.id);
    const posted = storyPlanTarget(plan, posting.ref);
    const at = replay.findIndex((s) => s.ref === posted?.ref);
    const received = replay[at];
    const [provider, other] = plan.rows.filter((row) => {
      const frame = row.issue?.callStack?.[0];
      return (
        frame?.parentStoryId === root &&
        row.issue?.callStack?.length === 1 &&
        posted?.basedOn.includes(row.ref) &&
        story.composition?.roleBindings?.some(
          (binding) =>
            binding.providerStoryId === row.storyId &&
            binding.returnStepId === row.stepId &&
            (binding.slotStepRef === frame.slotStepId ||
              binding.slotStepRef === root + '#' + frame.slotStepId),
        )
      );
    });
    if (
      !provider ||
      other ||
      !received ||
      !received.values.receipt_id ||
      replay.find((s) => s.ref === provider.ref)?.values.id !==
        received.values.receipt_id ||
      received.values.paid_minor !== 3900 ||
      replay.some((s) => s.status >= 400 || s.gaps.length) ||
      at === replay.length - 1
    ) {
      issues.push('variationOf: incomplete payment ' + story.id);
      continue;
    }
    for (const wrongBill of [true, false]) {
      const copy = structuredClone(after);
      const providerStory = copy.stories.find(
        (s) => s.id === provider.storyId,
      )!;
      for (const scene of providerStory.scenes) {
        for (const step of scene.steps) {
          if (!isCreate(step) || !step.values) continue;
          for (const [field, value] of Object.entries(step.values)) {
            if (wrongBill && field === 'bill_id')
              step.values[field] = 'other-bill';
            if (!wrongBill && value === 3900 && /minor/.test(field))
              step.values[field] = 3899;
          }
        }
      }
      const trial = evaluateScenario(copy, story.id);
      const proof = trial.find((s) => s.ref === provider.ref);
      const attempted = trial.findIndex((s) => s.ref === posted?.ref);
      const changed = wrongBill
        ? proof?.values.bill_id === 'other-bill'
        : proof?.values.paid_minor === 3899;
      if (!changed) {
        issues.push(
          'variationOf: inconclusive probe ' +
            story.id +
            (wrongBill ? ' wrong bill' : ' short payment'),
        );
        continue;
      }
      if (
        trial[attempted]?.status !== 409 ||
        trial.slice(attempted + 1).some((s) => s.status < 400)
      )
        issues.push(
          'variationOf: missing rejection ' +
            story.id +
            (wrongBill ? ' wrong bill' : ' short payment'),
        );
    }
  }
  return issues;
}
