import assert from 'node:assert/strict';
import { operationsOf } from '../runtime/sources.mjs';

// Studio materializes these schema defaults on the first save.
export function normalizedFacts(files) {
  const result = structuredClone(files);
  for (const item of Object.values(result)) {
    if (item.type === 'story' && item.composition) {
      item.composition.prerequisiteBindings ??= [];
      item.composition.roleBindings ??= [];
      for (const binding of item.composition.roleBindings)
        binding.inputBindings ??= {};
    }
    if (item.type === 'entity')
      for (const field of item.attributes ?? [])
        if (field.keyData === undefined) field.keyData = false;
  }
  return result;
}
export function verifyBoundary(before, after) {
  const original = normalizedFacts(before);
  const current = normalizedFacts(after);
  const values = Object.values(original);
  const byKey = (key, category) => {
    const hits = values.filter(
      (v) => v.type === 'entity' && v.category === category && v.key === key,
    );
    assert.equal(hits.length, 1, key);
    return hits[0].id;
  };
  const target = byKey('confirmation.subscription-payment', 'evidence');
  const subscriber = byKey('role.subscriber', 'role');
  const paymentAgent = byKey('role.payment-agent', 'role');
  const entries = Object.entries(original).filter(
    ([, item]) => item.type === 'story' && item.id === 'subscribe-core',
  );
  assert.equal(entries.length, 1);
  const [[file, story]] = entries;
  assert(
    operationsOf(story).some(
      (step) =>
        step.id === 'paid-1' &&
        step.operation.action === 'create' &&
        step.objectRef === target,
    ),
  );
  const isRead = (s) =>
    s.operation.action === 'read' &&
    s.operation.cardinality === 'one' &&
    s.objectRef === target &&
    s.actorRef === subscriber &&
    ['authorized', 'own'].includes(s.scope) &&
    (s.readKind ?? 'canonical_detail') === 'canonical_detail' &&
    ['paid-1', 'subscribe-core#paid-1'].includes(s.targetRef);
  const reads = operationsOf(current[file]).filter(isRead);
  assert.equal(
    reads.length,
    1,
    'Expected a subscriber read of the same receipt',
  );
  const [read] = reads;
  const prior = operationsOf(story).find(isRead);
  if (prior) {
    assert(!prior.deniedActorRefs?.includes(paymentAgent));
    prior.deniedActorRefs = [...(prior.deniedActorRefs ?? []), paymentAgent];
  } else {
    assert.deepEqual(read.deniedActorRefs, [paymentAgent]);
    story.scenes.at(-1).steps.push(read);
  }
  assert.deepEqual(current, original, 'Unrelated model or permission change');
  return { target, subscriber, paymentAgent, ref: `${story.id}#${read.id}` };
}
