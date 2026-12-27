import { randomUUID } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  ModelingExecuteResponseSchema,
  ModelingGetStateResponseSchema,
  ModelingInspectResponseSchema,
  ModelingRehearseResponseSchema,
  type ModelingBase,
} from '@evidence/protocol/modeling';
import { createEmptyDomainModel } from '@evidence/schema';
import { workspacePaths } from '@evidence/model-io';
import { parseRequest, state as runtimeState } from '@evidence/protocol';
import { createRuntimeHost } from './host.js';
import { openEditor } from './editor.js';
import { readDelivery } from './readDelivery.js';
import { createWorkspace, readWorkspaceSnapshot } from './workspaces.js';
import { openStandaloneMcp } from './workspaceMcp.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
async function workspace() {
  const root = mkdtempSync(path.join(tmpdir(), 'workspace-mcp-'));
  roots.push(root);
  await createWorkspace(root, createEmptyDomainModel({ name: 'before' }));
  return root;
}
const seed = `const domain = Context("课程业务", {kind:"domain"})
Party("溪桥课堂", {domain:domain})`;
const rename = 'Change(FindParty("溪桥课堂"),{label:"溪桥学院"})';
const executeArgs = (
  base: ModelingBase,
  program: string,
  intent: 'apply' | 'preview' = 'apply',
) => ({
  base,
  program,
  intent,
  description: '保存业务事实',
  operationId: randomUUID(),
});
async function state(call: (name: string, args: unknown) => Promise<unknown>) {
  const result = ModelingGetStateResponseSchema.parse(
    await call('get_state', {}),
  );
  if (result.status !== 'ok') throw Error(JSON.stringify(result));
  return result;
}
const execute = async (
  call: (name: string, args: unknown) => Promise<unknown>,
  base: ModelingBase,
  program: string,
) =>
  ModelingExecuteResponseSchema.parse(
    await call('execute', executeArgs(base, program)),
  );

it('owns the standalone workspace lease in read-only R mode and refuses writes', async () => {
  const root = await workspace();
  const mcp = await openStandaloneMcp(root);
  try {
    expect(mcp.port.listTools().map(({ name }) => name)).toEqual([
      'get_state',
      'read_guide',
      'inspect',
      'rehearse',
    ]);
    await expect(openEditor(root)).rejects.toThrow('WORKSPACE_BUSY');
    const initial = await state((name, args) => mcp.port.call(name, args));
    expect(initial).toMatchObject({
      base: { revision: 0 },
      data: { mode: 'R' },
    });
    expect(
      await execute(
        (name, args) => mcp.port.call(name, args),
        initial.base,
        seed,
      ),
    ).toMatchObject({
      status: 'denied',
      committed: false,
      operationId: expect.any(String),
    });
    expect((await readWorkspaceSnapshot(root)).document.manifest.name).toBe(
      'before',
    );
    await mcp.close();
    await expect(mcp.port.call('get_state', {})).rejects.toThrow(
      'SESSION_CLOSED',
    );
    expect(mcp.port.listTools()).toEqual([]);
  } finally {
    await mcp.close();
  }
});

it('lets an explicit trusted command mode commit low-impact changes but leaves approval pending', async () => {
  const root = await workspace();
  const mcp = await openStandaloneMcp(root, { mode: 'W' });
  try {
    expect(mcp.port.listTools().map(({ name }) => name)).toEqual([
      'get_state',
      'read_guide',
      'inspect',
      'execute',
      'rehearse',
      'review',
    ]);
    const call = (name: string, args: unknown) => mcp.port.call(name, args);
    const initial = await state(call);
    expect(initial.data.mode).toBe('W');
    expect(await execute(call, initial.base, seed)).toMatchObject({
      status: 'committed',
      committed: true,
      base: { revision: 1 },
    });
    const saved = await readWorkspaceSnapshot(root);
    expect(saved.document.entities.map(({ label }) => label)).toContain(
      '溪桥课堂',
    );
    const next = await state(call);
    expect(await execute(call, next.base, rename)).toMatchObject({
      status: 'needs_approval',
      committed: false,
      impact: [expect.objectContaining({ summary: '修改 · 溪桥学院' })],
    });
    expect((await readWorkspaceSnapshot(root)).sourceDigest).toBe(
      saved.sourceDigest,
    );
    expect((await state(call)).base).toEqual(next.base);
  } finally {
    await mcp.close();
  }
});

it('opens a byte-for-byte historical procurement model, reads its sources and rehearses without changing delivery', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'historical-procurement-mcp-'));
  roots.push(root);
  const source = path.resolve(
    import.meta.dirname,
    '../../evidence-model-core/tests/fixtures/acceptance/procurement/.evidence/model',
  );
  const model = path.join(root, '.evidence/model');
  cpSync(source, model, { recursive: true });
  const contents = (dir: string) =>
    Object.fromEntries(
      readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => {
          const file = path.join(entry.parentPath, entry.name);
          return [path.relative(dir, file), readFileSync(file)];
        }),
    );
  const historicalFiles = contents(source);
  expect(contents(model)).toEqual(historicalFiles);
  const baseline = await readWorkspaceSnapshot(root);
  const { openapi } = await readDelivery(model);
  expect(Object.keys(openapi.paths).length).toBeGreaterThan(0);
  const mcp = await openStandaloneMcp(root, { selection: 'payment' });
  try {
    const current = await state(mcp.port.call);
    expect(current.data.mode).toBe('R');
    const stories = ModelingInspectResponseSchema.parse(
      await mcp.port.call('inspect', { view: 'search', query: 'payment' }),
    );
    const selection =
      stories.status === 'ok' && stories.data.view === 'search'
        ? stories.data.items.find(({ ref }) => ref.kind === 'story')?.ref
        : undefined;
    if (!selection) throw Error('Missing payment story');
    const evidence = ModelingInspectResponseSchema.parse(
      await mcp.port.call('inspect', {
        view: 'sources',
        ref: selection,
        fields: ['values.quantity', 'values.unit_price'],
      }),
    );
    expect(evidence).toMatchObject({
      status: 'ok',
      data: {
        items: expect.arrayContaining([
          expect.objectContaining({ field: 'values.quantity', value: 10 }),
          expect.objectContaining({ field: 'values.unit_price', value: 50 }),
        ]),
      },
    });
    const replay = ModelingRehearseResponseSchema.parse(
      await mcp.port.call('rehearse', {
        mode: 'replay',
        ref: selection,
        base: current.base,
      }),
    );
    expect(replay).toMatchObject({
      status: 'ok',
      passed: true,
      compiledCount: 3,
      totalCount: 3,
      gaps: [],
    });
  } finally {
    await mcp.close();
  }
  const reopened = await readWorkspaceSnapshot(root);
  expect(reopened.document.manifest.id).toBe('procurement-evolution');
  expect(reopened.sourceDigest).toBe(baseline.sourceDigest);
  expect(contents(model)).toEqual(historicalFiles);
  expect((await readDelivery(model)).openapi).toEqual(openapi);
});

it('displays only local historical user and assistant text and never changes transcript bytes', async () => {
  const root = realpathSync(await workspace());
  const directory = path.join(workspacePaths(root).cache, 'sessions');
  mkdirSync(directory, { recursive: true });
  const local = randomUUID();
  const text = (cwd: string, id: string) =>
    [
      { type: 'session', version: 3, id, cwd },
      { type: 'message', message: { role: 'user', content: '合同从哪里来？' } },
      {
        type: 'message',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: '来自归档合同。' },
            { type: 'thinking', text: 'private-thought' },
            { type: 'toolCall', text: 'private-tool-call' },
          ],
        },
      },
      {
        type: 'message',
        message: { role: 'toolResult', content: 'private-tool-output' },
      },
      { type: 'compaction', summary: 'private-summary' },
    ]
      .map((item) => JSON.stringify(item))
      .join('\n');
  const previousBytes = text(root, local);
  const localFile = path.join(directory, 'local.jsonl');
  writeFileSync(localFile, previousBytes);
  writeFileSync(
    path.join(directory, 'foreign.jsonl'),
    text(path.join(root, 'other'), randomUUID()),
  );
  const host = createRuntimeHost(() => undefined);
  try {
    const { sessionId } = runtimeState.parse(
      await host.handle(
        parseRequest('workspace.open', { root, readOnly: true }),
      ),
    );
    await expect(
      host.handle(parseRequest('modeling.history', { sessionId })),
    ).resolves.toMatchObject({
      data: {
        sessions: [
          {
            id: local,
            messages: [
              { role: 'user', text: '合同从哪里来？' },
              { role: 'assistant', text: '来自归档合同。' },
            ],
            truncated: false,
          },
        ],
      },
    });
  } finally {
    await host.shutdown(true);
  }
  expect(readFileSync(localFile, 'utf8')).toBe(previousBytes);
});

it('releases the lease on close and keeps failed closes retryable', async () => {
  const root = await workspace();
  const mcp = await openStandaloneMcp(root);
  expect(mcp.port.listTools()).toHaveLength(4);
  await mcp.close();
  await expect(mcp.port.call('get_state', {})).rejects.toThrow(
    'SESSION_CLOSED',
  );
  const reopened = await openEditor(root);
  await reopened.close();
});
