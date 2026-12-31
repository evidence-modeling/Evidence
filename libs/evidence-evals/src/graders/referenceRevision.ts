import { authoredStories } from '@evidence/model-core';
import { equalJsonData, type DomainModelDocument } from '@evidence/schema';
import type { RevisionEvidence } from '../promptfoo/businessRevision.js';
import { instance, replayBusiness } from './replayBusiness.js';

function visits(document: DomainModelDocument, revised: boolean) {
  const [root, extra] = replayBusiness(document);
  if (!root || extra || root.results.length !== 4) return;
  const [a, b, first, second] = root.results;
  if (
    a?.operation !== 'create' ||
    b?.operation !== 'create' ||
    first?.operation !== 'read' ||
    second?.operation !== 'read' ||
    first.scope !== 'public' ||
    second.scope !== 'public' ||
    first.sceneId === second.sceneId ||
    first.template !== second.template ||
    first.stepId !== second.stepId
  )
    return;
  const left = instance(a),
    right = instance(b);
  if (
    !left ||
    !right ||
    left.type !== right.type ||
    left.id === right.id ||
    first.target !== left.id ||
    second.target !== (revised ? right.id : left.id) ||
    instance(first)?.id !== first.target ||
    instance(second)?.id !== second.target
  )
    return;
  return { root: root.storyId, call: second.sceneId };
}

/** Compare the complete authored program with only the second input substituted. */
export function changedSecondCall(
  initial: DomainModelDocument,
  final: DomainModelDocument,
) {
  const visit = visits(initial, false);
  if (!visit || !equalJsonData(visit, visits(final, true))) return false;
  const before = authoredStories(initial);
  const after = authoredStories(final);
  const call = (stories: typeof before) =>
    stories
      .find((s) => s.id === visit.root)
      ?.scenes.flatMap((scene) => scene.steps)
      .find((s) => s.id === visit.call);
  const prior = call(before),
    next = call(after);
  if (prior?.kind !== 'reference' || next?.kind !== 'reference') return false;
  const keys = Object.keys(prior.bindings);
  if (
    keys.length !== 1 ||
    !next.bindings[keys[0]!] ||
    equalJsonData(prior.bindings, next.bindings)
  )
    return false;
  prior.bindings[keys[0]!] = next.bindings[keys[0]!]!;
  return (
    equalJsonData(before, after) &&
    (
      [
        'manifest',
        'entities',
        'relationships',
        'rules',
        'assumptions',
        'disputes',
        'readme',
      ] as const
    ).every((key) => equalJsonData(initial[key], final[key]))
  );
}

/** Workbench handles are opaque. Match the approval to its diff handle and the
 * unique original access policy to the instance used across calls. */
export function proposedPublicRead(
  document: DomainModelDocument,
  checked: Extract<
    RevisionEvidence['events'][number],
    { kind: 'draft.checked' }
  >,
) {
  const [change, extra] = checked.diff;
  if (
    extra ||
    change?.kind !== 'updated' ||
    change.field !== 'access' ||
    change.ref.kind !== 'entity' ||
    !Array.isArray(change.after) ||
    !checked.requiredApprovals.some(({ ref }) => equalJsonData(ref, change.ref))
  )
    return false;
  const candidates = document.entities.filter(
    (e) =>
      e.category === 'participant' &&
      e.access &&
      equalJsonData(e.access, change.before),
  );
  const [subject] = candidates;
  if (
    candidates.length !== 1 ||
    subject?.category !== 'participant' ||
    !subject.access ||
    subject.access.some(
      (a) => a.operation === 'read' && a.scope === 'public',
    ) ||
    !subject.access.some((a) => a.operation === 'create') ||
    change.after.length !== subject.access.length + 1 ||
    !change.after.some((a) =>
      equalJsonData(a, { operation: 'read', scope: 'public' }),
    )
  )
    return false;
  const proposed = change.after;
  if (!subject.access.every((a) => proposed.some((b) => equalJsonData(a, b))))
    return false;
  return replayBusiness(document).some(({ results }) =>
    results.some((source) => {
      const article = instance(source);
      return (
        source.operation === 'create' &&
        article?.type === subject.id &&
        results.some(
          (archive) =>
            archive.operation === 'create' &&
            archive.sceneId !== source.sceneId &&
            instance(archive)?.type !== article.type &&
            Object.values(archive.uses ?? {}).includes(article.id),
        )
      );
    }),
  );
}
