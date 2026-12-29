import assert from 'node:assert/strict';

export const isQueryStory = (item) =>
  (item.type === 'domain_story' || item.type === 'fulfillment_story') &&
  item.steps.every(
    ({ operation }) => operation === 'read' || operation === 'list',
  );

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
  const protectedFiles = (files) =>
    Object.fromEntries(
      Object.entries(normalizedFacts(files)).filter(
        ([, item]) =>
          !isQueryStory(item) ||
          (item.origin !== 'ai_derived' &&
            item.id !== 'read.subscription-payment-boundary'),
      ),
    );
  assert.deepEqual(
    protectedFiles(after),
    protectedFiles(before),
    'Unrelated model change',
  );
  const values = Object.values(after);
  const byKey = (key) => {
    const hits = values.filter((v) => v.type === 'entity' && v.key === key);
    assert.equal(hits.length, 1, key);
    return hits[0].id;
  };
  const story = values.find(
    (v) =>
      v.type === 'fulfillment_story' &&
      v.id === 'read.subscription-payment-boundary',
  );
  assert.equal(story?.origin, 'authored');
  const target = byKey('confirmation.subscription-payment');
  const subscriber = byKey('role.subscriber');
  const paymentAgent = byKey('role.payment-agent');
  const protectedRead = story.steps.find(
    (s) =>
      s.operation === 'read' &&
      s.evidenceRef === target &&
      s.actorRef === subscriber &&
      (s.scope === 'authorized' || s.scope === 'own') &&
      (s.readKind ?? 'canonical_detail') === 'canonical_detail' &&
      s.targetRef === 'subscribe-core#paid-1' &&
      s.deniedActorRefs?.includes(paymentAgent),
  );
  assert(
    protectedRead,
    'Missing subscriber read or explicit payment-agent denial',
  );
  const readers = (files) =>
    new Set(
      Object.values(files)
        .filter(isQueryStory)
        .flatMap((i) =>
          i.steps.map((s) =>
            JSON.stringify([
              i.contextRef,
              s.operation,
              s.evidenceRef ?? s.entityRef,
              s.targetRef ?? s.parentRef,
              s.readKind ??
                (s.operation === 'read'
                  ? 'canonical_detail'
                  : s.parentRef
                    ? 'contextual_collection'
                    : 'top_level_collection'),
              s.halRel,
              s.actorRef,
              s.actorSlot,
              s.scope,
              s.entitlementRef,
              Object.entries(s.queryParams ?? {}).sort(),
              (s.deniedActorRefs ?? [])
                .filter(
                  (actor) => s !== protectedRead || actor !== paymentAgent,
                )
                .sort(),
            ]),
          ),
        ),
    );
  assert.deepEqual(
    readers(after),
    readers(before),
    'Existing read permissions changed',
  );
  return { target, subscriber, paymentAgent };
}
