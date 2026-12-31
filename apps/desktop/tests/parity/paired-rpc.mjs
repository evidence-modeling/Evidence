import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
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
import { resolve, join } from 'node:path';
import { snapshot } from '../../scripts/recording/runtime/sources.mjs';
import { copyFixture } from '../../scripts/recording/runtime/workspace.mjs';
const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
  encoding: 'utf8',
}).trim();
const run = resolve('dist/desktop-parity', sha, randomUUID());
mkdirSync(run, { recursive: true });
console.log(run);
const cli = resolve('apps/cli/dist/cli.js');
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
  const [
    { VERSION },
    { createRuntimeRpcClient },
    { applyStoryAnalysis },
    { storyOperation },
  ] = await Promise.all([
    import(import.meta.resolve('@evidence/protocol')),
    import(import.meta.resolve('@evidence/runtime/rpc')),
    import(import.meta.resolve('@evidence/model-core')),
    import(import.meta.resolve('@evidence/schema')),
  ]);
  temporary = realpathSync(mkdtempSync(join(tmpdir(), 'evidence-parity-')));
  const env = { ...process.env, HOME: temporary, USERPROFILE: temporary };
  const native = (root, ...args) =>
    execFileSync(process.execPath, [cli, ...args], {
      cwd: root,
      env,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 90000,
    }).trim();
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
    for (const { draft, replay, readiness, ...source } of stories) {
      assert.equal(source.type, 'story');
      assert.deepEqual(source, sources.get(source.id));
    }
    const expected =
      name === 'column-subscription'
        ? stories.find(({ id }) => id === 'journey-subscribe-prepaid')
        : stories.find(({ replay }) =>
            replay.steps.some(({ receipt }) => receipt?.stepRef),
          );
    assert(expected, `Missing replay with receipts for ${name}`);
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
    // Published reports group projections by execution role and keep route
    // bindings on the source operation, not on each replay occurrence.
    const reports = [...published.businessStories, ...published.systemStories];
    assert.deepEqual(
      reports.map(({ id }) => id),
      stories.map(({ id }) => id),
    );
    const bindings = new Map();
    for (const report of published.systemStories) {
      for (const step of report.steps)
        bindings.set(`${report.id}#${step.id}`, step.bindings);
    }
    for (const [index, report] of reports.entries()) {
      const { title, draft, replay, readiness } = stories[index];
      assert.equal(title, report.title);
      assert.equal(draft, report.draft ?? false);
      assert.deepEqual(readiness, report.readiness);
      if (draft) {
        assert.equal(report.replay, undefined);
        assert.equal(replay.status, 'narrative_only');
        assert.equal(replay.passed, false);
        continue;
      }
      assert.deepEqual(replay, {
        ...report.replay,
        steps: report.replay.steps.map((step) =>
          step.operation
            ? {
                ...step,
                operation: storyOperation(step.operation),
                bindings: bindings.get(`${step.storyId}#${step.sourceStepId}`),
              }
            : step,
        ),
      });
    }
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
    proof.checks.push({ name, sourceDigest, flows: stories.length, tree });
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
