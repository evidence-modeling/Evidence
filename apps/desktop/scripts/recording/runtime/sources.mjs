import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';

const trees = new Map([
  ['business-stories', 'business_story'],
  ['domain-stories', 'domain_story'],
  ['fulfillment-stories', 'fulfillment_story'],
]);

// Only authored files count. Runtime flow indexes and exported .evidence/stories
// are projections, not proof of a successful save.
export async function snapshot(workspace, signal) {
  const root = path.join(workspace, '.evidence/model');
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = new Map();
  const sources = new Map();
  const counts = {
    businessStories: 0,
    domainStories: 0,
    fulfillmentStories: 0,
    operations: 0,
  };
  for (const entry of entries) {
    if (entry.isDirectory() || entry.name === '.DS_Store') continue;
    signal?.throwIfAborted();
    assert(entry.isFile(), '磁盘模型有非普通文件。');
    const file = path.join(entry.parentPath, entry.name);
    const bytes = await readFile(file, { signal });
    const name = path.relative(root, file).split(path.sep).join('/');
    if (name === '.model.stage-transaction/state') {
      assert(
        /^idle:[a-f0-9-]{36}\n$/u.test(bytes.toString('utf8')),
        '模型事务尚未结束。',
      );
      continue;
    }
    const value = file.endsWith('.json')
      ? JSON.parse(bytes.toString('utf8'))
      : undefined;
    files.set(name, {
      digest: createHash('sha256').update(bytes).digest('hex'),
      value,
    });
    if (value === undefined) continue;
    const tree = name.split('/')[0];
    assert(!['stories', 'journeys', 'read-stories'].includes(tree), name);
    if (
      !trees.has(tree) &&
      !(typeof value?.type === 'string' && value.type.endsWith('_story'))
    )
      continue;
    assert.equal(value.type, trees.get(tree), name);
    assert(value.id && !sources.has(value.id), name);
    sources.set(value.id, value);
    if (value.type === 'business_story') counts.businessStories++;
    else {
      if (value.type === 'domain_story') counts.domainStories++;
      else counts.fulfillmentStories++;
      counts.operations += value.steps.length;
    }
  }
  const digest = createHash('sha256');
  for (const name of [...files.keys()].sort())
    digest.update(JSON.stringify([name, files.get(name).digest]));
  return { files, sources, counts, digest: digest.digest('hex') };
}

// Appending a scene changes the existing business story, but must not count
// its already saved operations again or replace any previous steps.
export function appendedSources(before, after) {
  const changes = {
    businessStories: 0,
    domainStories: 0,
    fulfillmentStories: 0,
    operations: 0,
  };
  for (const id of before.keys()) assert(after.has(id));
  for (const [id, source] of after) {
    const prior = before.get(id);
    if (same(prior, source)) continue;
    const business = source.type === 'business_story';
    const key = business ? 'scenes' : 'steps';
    const old = prior?.[key] ?? [];
    if (prior) {
      assert.equal(prior.type, source.type);
      assert.deepEqual(source[key].slice(0, old.length), old);
      for (const [name, value] of Object.entries(prior.inputs ?? {}))
        assert.equal(source.inputs[name], value);
    }
    if (business) changes.businessStories++;
    else {
      if (source.type === 'domain_story') changes.domainStories++;
      else changes.fulfillmentStories++;
      changes.operations += source.steps.length - old.length;
    }
  }
  return changes;
}

const methods = {
  list: 'GET',
  read: 'GET',
  issue: 'POST',
  create: 'POST',
  update: 'PATCH',
  replace: 'PUT',
  delete: 'DELETE',
};

// Ignore technical reads only when matching the source timeline. Each authored
// occurrence must still resolve to its own operation in the published contract.
export function checkDelivery(plan, contract, id, operations) {
  const flow = plan.data.flows.find(
    (f) => f.origin === 'authored' && f.id === id,
  );
  assert(flow, 'Missing authored acceptance flow');
  const steps = flow.steps.filter((s) => !s.provenance.purpose);
  assert.deepEqual(
    steps.map((s) => s.occurrenceId),
    operations.map((o) => o.ref),
  );
  for (const [index, { step }] of operations.entries()) {
    const { route, status } = steps[index];
    assert.equal(route.method, methods[step.operation]);
    assert.equal(route.entityRef, step.entityRef ?? step.evidenceRef);
    assert.equal(steps[index].actingRoleRef, step.actorRef);
    assert(status >= 200 && status < 300);
    const operation =
      contract.paths[route.path.split('?')[0]]?.[route.method.toLowerCase()];
    assert(
      operation?.operationId && operation.operationId === route.operationId,
    );
  }
  return steps.length;
}
