import assert from 'node:assert/strict';

// Studio materializes these schema defaults on the first save.
export function normalizedFacts(files) {
  const result = structuredClone(files);
  for (const item of Object.values(result)) {
    if (item.type === 'business_story' && item.assembly) {
      item.assembly.prerequisiteBindings ??= [];
      item.assembly.roleBindings ??= [];
      for (const binding of item.assembly.roleBindings)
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
  const byKey = (key) => {
    const hits = values.filter((v) => v.type === 'entity' && v.key === key);
    assert.equal(hits.length, 1, key);
    return hits[0].id;
  };
  const target = byKey('confirmation.subscription-payment');
  const subscriber = byKey('role.subscriber');
  const paymentAgent = byKey('role.payment-agent');
  const entries = Object.entries(original).filter(
    ([, item]) =>
      item.type === 'fulfillment_story' && item.id === 'subscribe-core',
  );
  assert.equal(entries.length, 1);
  const [[file, story]] = entries;
  assert(
    story.steps.some(
      (step) =>
        step.id === 'paid-1' &&
        step.operation === 'issue' &&
        step.evidenceRef === target,
    ),
  );
  const isRead = (s) =>
    s.operation === 'read' &&
    s.evidenceRef === target &&
    s.actorRef === subscriber &&
    ['authorized', 'own'].includes(s.scope) &&
    (s.readKind ?? 'canonical_detail') === 'canonical_detail' &&
    ['paid-1', 'subscribe-core#paid-1'].includes(s.targetRef);
  const reads = current[file].steps.filter(isRead);
  assert.equal(
    reads.length,
    1,
    'Expected a subscriber read of the same receipt',
  );
  const [read] = reads;
  const prior = story.steps.find(isRead);
  if (prior) {
    assert(!prior.deniedActorRefs?.includes(paymentAgent));
    prior.deniedActorRefs = [...(prior.deniedActorRefs ?? []), paymentAgent];
  } else {
    assert.deepEqual(read.deniedActorRefs, [paymentAgent]);
    story.steps.push(read);
  }
  assert.deepEqual(current, original, 'Unrelated model or permission change');
  return { target, subscriber, paymentAgent, ref: `${story.id}#${read.id}` };
}
