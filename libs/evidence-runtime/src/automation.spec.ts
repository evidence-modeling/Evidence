import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { it, expect, vi } from 'vitest';
import { parseRequest, state, type Method } from '@evidence/protocol';
import { createRuntimeHost } from './host.js';
import { createWorkspace, readWorkspaceSnapshot } from './workspaces.js';
import { commitModelDirectory, openWorkspace } from '@evidence/model-io';
import { openEditor } from './editor.js';
import * as preview from './preview.js';

it.each(['preview', 'failed preview', 'close'] as const)(
  'defers desktop publication until %s without losing the opening revision',
  async (trigger) => {
    const root = mkdtempSync(path.join(tmpdir(), 'deferred-artifacts-'));
    const notify = vi.fn();
    const host = createRuntimeHost(notify, { automated: true });
    const call = (method: Method, params: unknown) =>
      host.handle(parseRequest(method, params));
    try {
      const { document } = await readWorkspaceSnapshot(
        path.resolve(
          import.meta.dirname,
          '../../evidence-model-core/tests/fixtures/acceptance/procurement',
        ),
      );
      await createWorkspace(root, document);
      const { sessionId, revision } = state.parse(
        await call('workspace.open', { root, deferInitialArtifacts: true }),
      );
      await call('workspace.snapshot', { sessionId });
      await call('story.read', { sessionId, revision, flowId: 'payment' });
      expect(
        notify.mock.calls.some(([event]) => event.params.type === 'artifacts'),
      ).toBe(false);
      if (trigger !== 'close') {
        if (trigger === 'failed preview') {
          const failure = vi
            .spyOn(preview, 'previewDelivery')
            .mockRejectedValueOnce(new Error('comparison failed'));
          try {
            await expect(
              call('delivery.preview', { sessionId, revision }),
            ).rejects.toThrow('comparison failed');
          } finally {
            failure.mockRestore();
          }
        } else {
          await call('delivery.preview', { sessionId, revision });
          expect(
            notify.mock.calls.some(
              ([event]) => event.params.type === 'artifacts',
            ),
          ).toBe(false);
        }
        await vi.waitFor(
          () =>
            expect(notify).toHaveBeenCalledWith(
              expect.objectContaining({
                params: expect.objectContaining({
                  type: 'artifacts',
                  revision,
                }),
              }),
            ),
          { timeout: 5000 },
        );
      }
      await call('workspace.close', { sessionId });
      const completed = notify.mock.calls.filter(
        ([event]) =>
          event.params.type === 'artifacts' &&
          event.params.revision === revision &&
          event.params.data.status.delivery.kind === 'synced' &&
          event.params.data.status.sensors.kind === 'checked',
      );
      expect(completed).toHaveLength(1);
    } finally {
      await host.shutdown(true);
      rmSync(root, { recursive: true, force: true });
    }
  },
  15000,
);

it('regenerates one failed publication from the same saved revision without overwriting user files', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'retry-artifacts-'));
  const notify = vi.fn();
  const host = createRuntimeHost(notify, { automated: true });
  const call = (method: Method, params: unknown) =>
    host.handle(parseRequest(method, params));
  try {
    const { document } = await readWorkspaceSnapshot(
      path.resolve(
        import.meta.dirname,
        '../../evidence-model-core/tests/fixtures/acceptance/procurement',
      ),
    );
    const workspace = await createWorkspace(root, document);
    mkdirSync(workspace.acceptance, { recursive: true });
    const note = path.join(workspace.acceptance, 'notes.md');
    writeFileSync(note, 'owner');
    const { sessionId, revision, sourceDigest } = state.parse(
      await call('workspace.open', { root }),
    );
    const retry = (operationId: string, expectedRevision = revision) =>
      call('workspace.regenerate', {
        sessionId,
        operationId,
        expectedRevision,
      });
    const statuses = () =>
      notify.mock.calls
        .filter(([event]) => event.params.type === 'artifacts')
        .map(([event]) => event.params.data.status);
    await vi.waitFor(
      () =>
        expect(statuses().at(-1)).toMatchObject({
          revision,
          sourceDigest,
          delivery: { kind: 'failed' },
          acceptance: { kind: 'failed' },
          sensors: { kind: 'checked' },
        }),
      { timeout: 5000 },
    );
    expect(readFileSync(note, 'utf8')).toBe('owner');
    rmSync(note);
    notify.mockClear();
    await expect(retry('stale', revision + 1)).rejects.toThrow(
      'REVISION_CONFLICT',
    );
    const receipt = await retry('retry');
    expect(receipt).toMatchObject({
      revision,
      sessionId,
      operationId: 'retry',
    });
    expect(await retry('retry')).toEqual(receipt);
    await expect(retry('other-window')).rejects.toThrow(
      'ARTIFACT_RETRY_UNAVAILABLE',
    );
    await vi.waitFor(
      () =>
        expect(statuses().at(-1)).toMatchObject({
          revision,
          sourceDigest,
          delivery: { kind: 'synced' },
          acceptance: { kind: 'synced' },
          sensors: { kind: 'checked' },
        }),
      { timeout: 5000 },
    );
    expect(
      statuses().filter(
        (status) =>
          status.delivery.kind === 'running' &&
          status.sensors.kind === 'running',
      ),
    ).toHaveLength(1);
    const contract = path.join(workspace.release, 'openapi.json');
    expect(JSON.parse(readFileSync(contract, 'utf8'))).toHaveProperty(
      'openapi',
    );
    expect((await readWorkspaceSnapshot(root)).sourceDigest).toBe(sourceDigest);
    await expect(retry('after-success')).rejects.toThrow(
      'ARTIFACT_RETRY_UNAVAILABLE',
    );
  } finally {
    await host.shutdown(true);
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);

it('uses one lease and revision for manual edits, undo, delivery and external-change protection', async () => {
  const notify = vi.fn();
  const host = createRuntimeHost(notify, { automated: true });
  const root = mkdtempSync(path.join(tmpdir(), 'server-'));
  const call = async (method: Method, params: unknown) =>
    host.handle(parseRequest(method, params)) as Promise<
      Record<string, unknown>
    >;
  try {
    const { sessionId } = await call('workspace.create', {
      root,
      name: 'first',
    });
    expect((await call('workspace.open', { root })).sessionId).toBe(sessionId);
    await expect(openEditor(root)).rejects.toThrow('WORKSPACE_BUSY');
    const write = {
      sessionId,
      operationId: 'rename',
      expectedRevision: 0,
      operator: 'update_model_manifest',
      input: { name: 'second' },
    };
    const receipt = await call('model.apply', write);
    expect(receipt).toMatchObject({ revision: 1 });
    expect(await call('model.apply', write)).toEqual(receipt);
    await expect(
      call('workspace.regenerate', {
        sessionId,
        operationId: 'unsaved',
        expectedRevision: 1,
      }),
    ).rejects.toThrow('SAVE_REQUIRED');
    expect((await readWorkspaceSnapshot(root)).document.manifest.name).toBe(
      'first',
    );
    await expect(
      call('model.undo', {
        sessionId,
        operationId: 'stale',
        expectedRevision: 0,
      }),
    ).rejects.toThrow('REVISION_CONFLICT');
    await call('model.undo', {
      sessionId,
      operationId: 'undo',
      expectedRevision: 1,
    });
    await call('workspace.flush', { sessionId });
    await vi.waitFor(
      () =>
        expect(notify).toHaveBeenCalledWith(
          expect.objectContaining({
            params: expect.objectContaining({ type: 'artifacts', revision: 2 }),
          }),
        ),
      { timeout: 5000 },
    );
    await call('workspace.close', { sessionId });
    const current = await readWorkspaceSnapshot(root);
    expect(current.document.manifest.name).toBe('first');
    current.document.manifest.name = 'external';
    await commitModelDirectory(openWorkspace(root).model, current.document, {
      expectedDigest: current.sourceDigest,
    });
    await vi.waitFor(
      () =>
        expect(notify).toHaveBeenCalledWith(
          expect.objectContaining({
            params: expect.objectContaining({ type: 'conflict' }),
          }),
        ),
      { timeout: 5000 },
    );
    await expect(
      call('workspace.regenerate', {
        sessionId,
        operationId: 'conflict',
        expectedRevision: 2,
      }),
    ).rejects.toThrow('SOURCE_CHANGED');
    await expect(
      call('model.redo', {
        sessionId,
        operationId: 'redo',
        expectedRevision: 2,
      }),
    ).rejects.toThrow('SOURCE_CHANGED');
    await call('workspace.close', { sessionId, discard: true });
    expect((await readWorkspaceSnapshot(root)).document.manifest.name).toBe(
      'external',
    );
  } finally {
    await host.shutdown(true);
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);
