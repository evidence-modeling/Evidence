import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { RETIRED_MODEL_STORY_TREES } from '@evidence/model-core';
import { StorySchema } from '@evidence/schema';

export function operationsOf(story) {
  return story.scenes.flatMap(({ steps }) =>
    steps.filter((step) => step.kind === 'operation'),
  );
}

function operationCount(story) {
  let count = 0;
  for (const { steps } of story.scenes)
    for (const step of steps) if (step.kind === 'operation') count++;
  return count;
}

// Only authored files count. Runtime flow indexes and exported .evidence/stories
// are projections, not proof of a successful save.
export async function snapshot(workspace, signal) {
  const root = path.join(workspace, '.evidence/model');
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = new Map();
  const sources = new Map();
  let operations = 0;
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
    assert(!RETIRED_MODEL_STORY_TREES.includes(tree), name);
    if (typeof value?.type === 'string')
      assert(value.type !== 'journey' && !value.type.endsWith('_story'), name);
    if (tree !== 'stories') {
      assert.notEqual(value?.type, 'story', name);
      continue;
    }
    assert(
      StorySchema.safeParse(value).success && !sources.has(value.id),
      name,
    );
    sources.set(value.id, value);
    operations += operationCount(value);
  }
  assert.equal(files.get('model.json')?.value?.storyFormat, 2, 'model.json');
  const counts = { stories: sources.size, operations };
  const digest = createHash('sha256');
  for (const name of [...files.keys()].sort())
    digest.update(JSON.stringify([name, files.get(name).digest]));
  return { files, sources, counts, digest: digest.digest('hex') };
}

// Append to the final scene or start new ones. Prior calls, bindings, overrides
// and narrative decisions are just as immutable as their saved operations.
export function appendedSources(before, after) {
  const changes = { stories: 0, operations: 0 };
  for (const id of before.keys()) assert(after.has(id));
  for (const [id, source] of after) {
    const prior = before.get(id);
    if (same(prior, source)) continue;
    if (prior) {
      assert.deepEqual(source.composition, prior.composition);
      for (const [index, old] of prior.scenes.entries()) {
        const scene = source.scenes[index];
        assert(scene);
        if (index < prior.scenes.length - 1) assert.deepEqual(scene, old);
        else {
          assert.equal(scene.id, old.id);
          assert.equal(scene.title, old.title);
          assert.deepEqual(scene.steps.slice(0, old.steps.length), old.steps);
        }
      }
      for (const [name, value] of Object.entries(prior.inputs))
        assert.equal(source.inputs[name], value);
      changes.operations -= operationCount(prior);
    }
    changes.stories++;
    changes.operations += operationCount(source);
  }
  return changes;
}

const methods = { read: 'GET', create: 'POST', delete: 'DELETE' };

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
    const { action, mode } = step.operation;
    const method =
      action === 'update'
        ? mode === 'full'
          ? 'PUT'
          : 'PATCH'
        : methods[action];
    assert.equal(route.method, method);
    assert.equal(route.entityRef, step.objectRef);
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
