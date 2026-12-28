import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';

export const readTools = ['get_state', 'inspect', 'read_guide', 'rehearse'];

/** Exercise the installed executable as an external MCP client, outside the source tree. */
export async function withModelingCli(executable, args, options, check) {
  const child = spawn(executable, args, {
    ...options,
    timeout: 30_000,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exit = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  let serial = 0;
  const send = (message) =>
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  async function request(method, params, expectedError) {
    const id = ++serial;
    send({ id, method, params });
    for (;;) {
      const { value, done } = await lines.next();
      assert(!done, `${method}: unexpected EOF`);
      const reply = JSON.parse(value);
      if (reply.id !== id) continue;
      if (expectedError) {
        assert.equal(reply.error?.code, -32602);
        assert.equal(reply.error.data?.code, expectedError);
        return reply.error.data;
      }
      assert(!reply.error, JSON.stringify(reply.error));
      return reply.result;
    }
  }
  try {
    const init = (version) => ({
      protocolVersion: '2025-03-26',
      capabilities: { experimental: { 'evidence/modeling': { version } } },
      clientInfo: { name: 'smoke', version: String(version) },
    });
    if (!args.includes('--bridge')) {
      for (const version of [1, 2]) {
        const refusal = await request(
          'initialize',
          init(version),
          'unsupported_modeling_version',
        );
        assert.deepEqual(refusal.supportedVersions, [3]);
      }
      await request('tools/list', {}, 'unsupported_modeling_version');
    }
    const info = await request('initialize', init(3));
    assert.equal(
      info.capabilities.experimental?.['evidence/modeling']?.version,
      3,
    );
    assert.equal(info.serverInfo.name, 'evidence-modeling');
    assert.match(info.serverInfo.version, /^3\./);
    send({ method: 'notifications/initialized' });
    const { tools } = await request('tools/list', {});
    for (const name of [
      'get_domain_model',
      'upsert_stories',
      'record_assumptions',
    ]) {
      await request('tools/call', { name, arguments: {} }, 'unknown_tool');
    }
    const call = async (name, input = {}) => {
      const result = await request('tools/call', { name, arguments: input });
      assert.deepEqual(
        result.structuredContent,
        JSON.parse(result.content[0].text),
      );
      assert.equal(result.structuredContent.status, 'ok');
      return result.structuredContent;
    };
    const state = await call('get_state');
    assert(!Object.hasOwn(state.data, 'budget'));
    const { data: index } = await call('read_guide');
    assert.equal(index.path, 'index');
    assert.equal(index.kind, 'index');
    assert.equal(index.version, state.data.guideVersion);
    const [related] = index.related;
    assert(related?.path && related.when);
    const { data: linked } = await call('read_guide', { path: related.path });
    assert.equal(linked.path, related.path);
    assert.equal(linked.title, related.title);
    const { data: journey } = await call('read_guide', {
      path: 'eml/journey',
    });
    assert.equal(journey.path, 'eml/journey');
    assert(journey.text.length && journey.examples?.length);
    const { structuredContent: missing } = await request('tools/call', {
      name: 'read_guide',
      arguments: { path: 'unknown-guide-path' },
    });
    assert.deepEqual(missing, {
      status: 'invalid_arguments',
      reason: 'guide.not_found',
      next: { path: 'index' },
    });
    await check(call, state, tools.map(({ name }) => name).sort());
  } finally {
    child.stdin.end();
    const [code, signal] = await exit;
    assert.equal(code, 0, signal ?? 'stdio shutdown');
  }
}

export async function checkInstalledModeling(cli, cwd, env) {
  const model = path.join(cwd, '.evidence', 'model');
  const snapshot = async () => {
    const files = await readdir(model, {
      recursive: true,
      withFileTypes: true,
    });
    return Promise.all(
      files
        .filter((entry) => entry.isFile())
        .map((entry) =>
          path.relative(model, path.join(entry.parentPath, entry.name)),
        )
        .sort()
        .map(async (name) => [name, await readFile(path.join(model, name))]),
    );
  };
  const before = await snapshot();
  for (const edit of [false, true]) {
    await withModelingCli(
      process.execPath,
      [cli, 'mcp', '--stdio', '--workspace', cwd, ...(edit ? ['--edit'] : [])],
      { cwd, env },
      async (call, { data, base }, names) => {
        assert.equal(data.mode, edit ? 'W' : 'R');
        assert.deepEqual(
          names,
          edit ? [...readTools, 'execute', 'review'].sort() : readTools,
        );
        const found = await call('inspect', {
          view: 'search',
          query: 'payment',
          depth: 2,
        });
        const story = found.data.items.find(
          ({ ref, title }) => ref.kind === 'story' && title === 'payment',
        );
        assert(story, 'Original payment story unavailable');
        const replay = await call('rehearse', {
          ref: story.ref,
          mode: 'replay',
          base,
        });
        assert(replay.passed && replay.totalCount > 0);
        assert.equal(replay.totalCount, replay.compiledCount);
        assert.deepEqual(replay.gaps, []);
        const sources = await call('inspect', {
          view: 'sources',
          ref: story.ref,
        });
        assert(sources.data.items.some(({ origin }) => origin?.step));
        const topology = await call('inspect', {
          view: 'topology',
          ref: data.model,
          fields: ['operation'],
        });
        assert(
          topology.data.items.some(({ value }) => value.method === 'POST'),
        );
        assert.deepEqual((await call('get_state')).base, base);
      },
    );
    assert.deepEqual(await snapshot(), before);
  }
}
