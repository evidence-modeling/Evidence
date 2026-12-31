import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyStoryAnalysis } from '@evidence/model-core';
import { VERSION } from '@evidence/protocol';
import { createRuntimeRpcClient } from '@evidence/runtime/rpc';
import { canonicalStepRef } from '@evidence/schema';
import { snapshot } from '../../scripts/recording/runtime/sources.mjs';
import {
  copyFixture,
  root,
} from '../../scripts/recording/runtime/workspace.mjs';

const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
  cwd: root,
  encoding: 'utf8',
}).trim();
const run = join(root, 'dist/desktop-parity', sha, randomUUID());
mkdirSync(run, { recursive: true });
console.log(run);
const cli = join(root, 'apps/cli/dist/cli.js');
function hashes(root) {
  return Object.fromEntries(
    readdirSync(root, { withFileTypes: true, recursive: true })
      .filter((f) => f.isFile())
      .map((f) => {
        const path = join(f.parentPath, f.name);
        return [
          path.slice(root.length + 1),
          createHash('sha256').update(readFileSync(path)).digest('hex'),
        ];
      }),
  );
}
const proof = { sha, checks: [], status: 'failed' };
let temporary;
let server;
let closed;
try {
  temporary = realpathSync(mkdtempSync(join(tmpdir(), 'evidence-parity-')));
  const env = { ...process.env, HOME: temporary, USERPROFILE: temporary };
  const runCli = (cwd, args, expectedStatus = 0) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      env,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 90000,
    });
    if (result.error) throw result.error;
    assert.equal(
      result.status,
      expectedStatus,
      `${args.join(' ')}: ${result.signal ?? result.status} ${result.stderr}`,
    );
    return result.stdout.trim();
  };
  const native = (cwd, ...args) => runCli(cwd, args);
  server = spawn(process.execPath, [cli, 'app-server', '--stdio'], {
    cwd: temporary,
    env,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  closed = once(server, 'close');
  const { call } = createRuntimeRpcClient(server.stdout, server.stdin);
  proof.handshake = await call('initialize', {
    version: VERSION,
  });
  for (const name of [
    'procurement',
    'home-renovation',
    'multi-context-procurement',
    'column-subscription',
  ]) {
    const [a, b] = await Promise.all(
      ['terminal', 'server'].map((side) =>
        copyFixture(join(temporary, side), name),
      ),
    );
    const { sessionId, revision, sourceDigest } = await call('workspace.open', {
      root: b,
    });
    const q = { sessionId, revision };
    const json = (...args) => JSON.parse(native(a, ...args));
    const data = async (method, fields = {}) =>
      (await call(method, { ...q, ...fields })).data;
    assert.equal(sourceDigest, native(a, 'inspect', '--digest'));
    assert.deepEqual(await data('model.inspect'), {
      ...json('inspect', '--json'),
      path: b,
    });
    assert.deepEqual(await data('check.run'), json('check', '--json'));
    for (const command of ['compile', 'lineage']) {
      const file = native(a, command);
      assert.deepEqual(
        (await data('model.' + command)).document,
        JSON.parse(readFileSync(file, 'utf8')),
      );
      rmSync(file);
    }
    const stories = json('story', '--format', 'json');
    const { sources } = await snapshot(b);
    assert.equal(stories.length, sources.size);
    const verifyStatus = stories.every(({ replay }) => replay.passed) ? 0 : 1;
    const verified = JSON.parse(
      runCli(a, ['story', 'verify', '--json'], verifyStatus),
    );
    assert.deepEqual(verified, stories);
    for (const { draft, replay, readiness, ...source } of verified) {
      assert.equal(source.type, 'story');
      assert.deepEqual(source, sources.get(source.id));
      sources.delete(source.id);
      assert.equal(replay.storyId, source.id);
      assert.equal(replay.observation, 'simulation');
      // Only the report adds labels, timeline, receipts and operation bindings.
      const { contextLabel, timeline, steps, ...rehearsal } = replay;
      const occurrences = steps.map(({ sceneId, stepId, ref }) => {
        assert.equal(ref, canonicalStepRef(sceneId, stepId));
        return { sceneId, stepId };
      });
      const result = await data('story.verify', { flowId: source.id });
      assert.deepEqual(result, { ...rehearsal, steps: occurrences });
    }
    const expected =
      name === 'column-subscription'
        ? stories.find(({ id }) => id === 'journey-subscribe-prepaid')
        : stories.find(({ id, replay }) =>
            // A query can replay another story's receipts as prerequisites.
            // story.read projects the issuing flow, not that query's prefix.
            replay.steps.some(
              ({ receipt, storyId }) => storyId === id && receipt?.stepRef,
            ),
          );
    assert(expected, `Missing replay with receipts for ${name}`);
    if (name === 'procurement') {
      const payment = stories.find(({ id }) => id === 'payment');
      assert.equal(payment.replay.status, 'passed');
      assert.equal(payment.replay.passed, true);
    }
    const { id: flowId } = expected;
    const story = await data('story.read', { flowId });
    assert.deepEqual(Object.keys(story).sort(), ['flow', 'projection']);
    assert.equal(story.flow.flowId, flowId);
    assert.equal(story.projection.storyTitle, expected.title);
    assert.equal(story.projection.prefixProgress, undefined);
    const delivery = await data('delivery.preview');
    const analysis = delivery.storyAnalysis.find(
      (item) => item.flowId === flowId,
    );
    assert(analysis, `Missing analysis for ${flowId} in ${name}`);
    const enriched = applyStoryAnalysis(story.projection, analysis);
    assert.deepEqual(enriched.prefixProgress, analysis.prefixProgress);
    assert.deepEqual(enriched.gapSlots, analysis.gapSlots);
    const receipts = new Map(
      expected.replay.steps.flatMap(({ receipt }) =>
        receipt?.stepRef ? [[receipt.stepRef, receipt]] : [],
      ),
    );
    const facts = ({
      stepRef,
      activity,
      timing,
      acceptanceStatus,
      gapSlots,
    }) => ({ stepRef, activity, timing, acceptanceStatus, gapSlots });
    const scenes = enriched.scenes.filter(({ stepRef }) => stepRef);
    assert(scenes.length, `Missing executed steps in ${flowId}`);
    for (const scene of scenes) {
      const receipt = receipts.get(scene.stepRef);
      assert(receipt, `Missing CLI receipt ${scene.stepRef}`);
      assert.deepEqual(facts(scene), facts(receipt));
    }
    if (name === 'column-subscription') {
      const request = story.flow.steps.find(
        (s) => s.entityKind === 'fulfillment_request' && s.asOf,
      );
      assert(request, `Missing request with an authored time in ${flowId}`);
      const stepRef = request.ref;
      const simulate = await data('story.simulate', {
        flowId,
        changes: { stepRef },
      });
      assert.deepEqual(
        { sourceDigest, ...simulate },
        json('story', 'simulate', '--flow', flowId, '--step', stepRef),
      );
    }
    native(a, 'export');
    await call('delivery.export', {
      sessionId,
      expectedRevision: 0,
      operationId: 'deliver',
    });
    const tree = hashes(a);
    assert.deepEqual(tree, hashes(b));
    const published = JSON.parse(
      readFileSync(join(b, '.evidence/stories/stories.json'), 'utf8'),
    );
    assert.deepEqual(published.stories, stories);
    assert.deepEqual(
      await data('delivery.diff'),
      json('diff', '--review-removals', '--format', 'json'),
    );
    assert.equal((await data('delivery.verify', { strict: true })).valid, true);
    native(b, 'export', '--verify', '--strict');
    await call('workspace.close', { sessionId });
    const swapped = await call('workspace.open', { root: a });
    assert.equal(
      (
        await call('delivery.verify', {
          sessionId: swapped.sessionId,
          revision: 0,
          strict: true,
        })
      ).data.valid,
      true,
    );
    await call('workspace.close', { sessionId: swapped.sessionId });
    proof.checks.push({
      name,
      sourceDigest,
      flows: stories.length,
      verifyStatus,
      tree,
    });
    console.log(name, stories.length, Object.keys(tree).length);
  }
  await call('shutdown');
  // CLI commands and RPCs have individual deadlines. Bound only the exit wait.
  const timer = setTimeout(() => server.kill('SIGKILL'), 10_000);
  try {
    const [code, signal] = await closed;
    assert.equal(code, 0, `app-server exited with ${signal ?? code}`);
    proof.status = 'passed';
  } finally {
    clearTimeout(timer);
  }
} finally {
  try {
    if (server && server.exitCode === null && server.signalCode === null)
      server.kill('SIGKILL');
    await closed;
  } finally {
    writeFileSync(join(run, 'paired-rpc.json'), JSON.stringify(proof, null, 2));
    if (temporary) rmSync(temporary, { recursive: true, force: true });
  }
}
