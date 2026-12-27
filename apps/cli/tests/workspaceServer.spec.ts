import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { VERSION } from '@evidence/protocol';
import { ModelingWorkbenchEventSchema } from '@evidence/protocol/modeling';
import { startOfflineModel } from './fixtures/offlineModel.js';
import { cli, start } from './workspaceServer.js';
it('shares one writer at v7, reports a stale client, resumes notifications and releases on EOF', async () => {
  const root = mkdtempSync(resolve(tmpdir(), 'p6-rpc-'));
  const { call, events, close } = start();
  try {
    await call('initialize', { version: VERSION });
    const { sessionId } = await call('workspace.create', {
      root,
      name: 'Start',
    });
    expect((await call('workspace.open', { root })).sessionId).toBe(sessionId);
    const edit = (n: number) => ({
      sessionId,
      operationId: 'id' + n,
      expectedRevision: n,
      operator: 'update_model_manifest',
      input: { name: '采购' + n },
    });
    for (let n = 0; n < 7; n++) await call('model.apply', edit(n));
    const a = await call('model.apply', edit(7));
    expect(a.revision).toBe(8);
    await expect(
      call('model.apply', { ...edit(7), operationId: 'other' }),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT', currentRevision: 8 });
    expect(await call('model.apply', edit(7))).toEqual(a);
    expect(
      (await call('workspace.flush', { sessionId })).persistedRevision,
    ).toBe(8);
    expect(events.filter((e) => e.params.type === 'applied')).toHaveLength(8);
    expect(
      (await call('events.resume', { sessionId, after: 1 })).events,
    ).toEqual(events.slice(1));
    const query = { sessionId, revision: 8 };
    const inspect = spawnSync(process.execPath, [cli, 'inspect', '--json'], {
      cwd: root,
      encoding: 'utf8',
    });
    expect((await call('model.inspect', query)).data).toEqual(
      JSON.parse(inspect.stdout),
    );
    const blocked = spawnSync(process.execPath, [cli, 'compile'], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(blocked.status).toBe(1);
    expect(blocked.stderr).toContain('WORKSPACE_BUSY');
    await call('workspace.close', { sessionId });
    expect((await call('workspace.snapshot', { sessionId })).revision).toBe(8);
  } finally {
    await close();
    try {
      expect(
        spawnSync(process.execPath, [cli, 'compile'], { cwd: root }).status,
      ).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}, 45000);
it('matches CLI checks and delivery for the same procurement fixture and blocks writes on a read-only handle', async () => {
  const root = mkdtempSync(resolve(tmpdir(), 'p6-parity-'));
  const { call, close } = start();
  try {
    cpSync(
      resolve(
        import.meta.dirname,
        '../../../libs/evidence-model-core/tests/fixtures/acceptance/procurement/.evidence/model',
      ),
      resolve(root, '.evidence/model'),
      { recursive: true },
    );
    await call('initialize', { version: VERSION });
    const { sessionId } = await call('workspace.open', { root });
    const q = { sessionId, revision: 0 };
    const check = spawnSync(process.execPath, [cli, 'check', '--json'], {
      cwd: root,
      encoding: 'utf8',
    });
    expect((await call('check.run', q)).data).toEqual(JSON.parse(check.stdout));
    const story = (await call('story.read', { ...q, flowId: 'payment' })).data;
    expect(story).toEqual({
      flow: expect.objectContaining({ flowId: 'payment' }),
      projection: expect.objectContaining({
        flowId: 'payment',
        scenes: expect.arrayContaining([
          expect.objectContaining({ stepRef: 'payment#signed' }),
        ]),
      }),
    });
    await expect(
      call('story.read', { ...q, flowId: 'missing-payment' }),
    ).rejects.toMatchObject({ code: 'STORY_NOT_FOUND' });
    await call('delivery.export', {
      sessionId,
      expectedRevision: 0,
      operationId: 'publish',
    });
    expect((await call('delivery.verify', q)).data).toMatchObject({
      valid: true,
      differences: [],
    });
    const verify = spawnSync(process.execPath, [cli, 'export', '--verify'], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(verify.status, verify.stderr).toBe(0);
    const sync = await call('story.syncReads', {
      sessionId,
      operationId: 'sync',
      expectedRevision: 0,
    });
    expect(
      (
        await call('story.syncReads', {
          sessionId,
          operationId: 'again',
          expectedRevision: sync.revision,
        })
      ).revision,
    ).toBe(sync.revision);
    await expect(
      call('delivery.export', {
        sessionId,
        operationId: 'sync',
        expectedRevision: sync.revision,
      }),
    ).rejects.toThrow('OPERATION_ID_REUSED');
    const ro = await call('workspace.open', { root, readOnly: true });
    await expect(
      call('model.undo', {
        sessionId: ro.sessionId,
        operationId: 'no',
        expectedRevision: 0,
      }),
    ).rejects.toThrow('READ_ONLY');
    await call('shutdown');
  } finally {
    await close();
    rmSync(root, { recursive: true, force: true });
  }
}, 45000);

it('promotes only managed drafts, reuses receipts, detects replay gaps and rejects old sessions after SIGKILL', async () => {
  const drafts = mkdtempSync(resolve(tmpdir(), 'p6-drafts-')),
    destination = mkdtempSync(resolve(tmpdir(), 'p6-target-'));
  const a = start(drafts);
  try {
    await a.call('initialize', { version: VERSION });
    const { sessionId } = await a.call('workspace.create', { name: '草稿' });
    const target = await a.call('workspace.create', {
      root: destination,
      name: '占用',
    });
    const save = {
      sessionId,
      operationId: 'save',
      destination,
      expectedRevision: 0,
    };
    await expect(a.call('workspace.saveDraft', save)).rejects.toThrow(
      'WORKSPACE_BUSY',
    );
    await a.call('workspace.close', { sessionId: target.sessionId });
    rmSync(resolve(destination, '.evidence'), { recursive: true });
    const saved = await a.call('workspace.saveDraft', save);
    expect(await a.call('workspace.saveDraft', save)).toEqual(saved);
    for (let i = 0; i < 130; i++)
      await a.call('model.apply', {
        sessionId,
        expectedRevision: i,
        operationId: String(i),
        operator: 'update_model_manifest',
        input: { name: '草稿' + i },
      });
    await a.call('workspace.flush', { sessionId });
    expect(
      await a.call('events.resume', { sessionId, after: 0 }),
    ).toMatchObject({ snapshotRequired: true, events: [] });
    const snapshot = await a.call('workspace.snapshot', { sessionId });
    await a.kill();
    const b = start();
    try {
      await b.call('initialize', { version: VERSION });
      await expect(b.call('workspace.snapshot', { sessionId })).rejects.toThrow(
        'SESSION_CLOSED',
      );
      const data = snapshot.data as { root: string };
      expect(
        (await b.call('workspace.open', { root: data.root })).sourceDigest,
      ).toEqual(snapshot.sourceDigest);
    } finally {
      await b.close();
    }
  } finally {
    await a.kill();
    for (const path of [drafts, destination])
      rmSync(path, { recursive: true, force: true });
  }
}, 45000);

it('supports an offline v2 Pi task and resumes its same terminal event without replaying work', async () => {
  const root = mkdtempSync(resolve(tmpdir(), 'v2-offline-task-'));
  const model = await startOfflineModel(root);
  const { call, events, close } = start(undefined, model.env);
  try {
    await call('initialize', { version: VERSION });
    const { sessionId } = await call('workspace.create', {
      root,
      name: 'Offline',
    });
    const clientId = randomUUID();
    const taskId = randomUUID();
    const turnId = randomUUID();
    const args = {
      sessionId,
      clientId,
      taskId,
      turnId,
      version: 1,
      mode: 'R',
      action: { kind: 'prompt', text: '检查要补充的材料' },
    } as const;
    expect(await call('modeling.start', args)).toMatchObject({
      accepted: true,
      taskId,
    });
    await expect
      .poll(
        () =>
          events.flatMap(({ params }) => {
            if (params.type !== 'modeling' || params.taskId !== taskId)
              return [];
            const parsed = ModelingWorkbenchEventSchema.parse(
              params.data.event,
            );
            return parsed.kind === 'task.finished' ? [parsed] : [];
          }),
        { timeout: 8000 },
      )
      .toEqual([
        expect.objectContaining({
          status: 'completed',
          saved: false,
          verified: false,
          answer: '本机离线测试',
        }),
      ]);
    const replay = await call('events.resume', { sessionId, after: 0 });
    expect(replay.events).toEqual(events);
    expect(await call('workspace.snapshot', { sessionId })).toMatchObject({
      revision: 0,
    });
    const heldId = randomUUID();
    await call('modeling.start', {
      ...args,
      taskId: heldId,
      turnId: randomUUID(),
      action: { kind: 'prompt', text: '等待取消' },
    });
    await model.held;
    await expect(
      call('modeling.cancel', {
        sessionId,
        taskId: heldId,
        clientId: randomUUID(),
      }),
    ).rejects.toThrow('MODELING_TASK_UNAVAILABLE');
    await call('modeling.cancel', { sessionId, taskId: heldId, clientId });
    await expect
      .poll(() =>
        events.flatMap(({ params }) => {
          if (params.type !== 'modeling' || params.taskId !== heldId) return [];
          const event = ModelingWorkbenchEventSchema.parse(params.data.event);
          return event.kind === 'task.finished' ? [event.status] : [];
        }),
      )
      .toEqual(['cancelled']);
    expect(await call('workspace.snapshot', { sessionId })).toMatchObject({
      revision: 0,
    });
  } finally {
    await model.close();
    await close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);
