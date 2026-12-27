import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { parseRequest, state } from '@evidence/protocol';
import {
  createRuntimeHost,
  createWorkspace,
  readWorkspaceSnapshot,
} from '@evidence/runtime';
import { createSensorsEngine } from '@evidence/sensors';
import { readModelDirectory } from '@evidence/model-io';

const fixture = path.resolve(
  import.meta.dirname,
  '../../../libs/evidence-schema/tests/fixtures/product-procurement',
);

it('runs deterministic diagnostics around a persisted manual edit and undo', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'desktop-diagnostics-'));
  const host = createRuntimeHost(() => undefined);
  const call = (method: string, params: unknown) =>
    host.handle(parseRequest(method, params));
  try {
    const { document } = await readModelDirectory(fixture);
    await createWorkspace(root, document);
    const { sessionId } = state.parse(await call('workspace.open', { root }));
    const report = (revision: number) =>
      call('sensors.run', { sessionId, revision });
    const latest = () => call('sensors.latest', { sessionId });
    expect(await report(0)).toMatchObject({
      data: { report: { blockCount: 0, unavailableSensors: [] } },
    });
    expect(await latest()).toMatchObject({
      data: { report: { blockCount: 0 } },
    });
    await call('model.apply', {
      sessionId,
      expectedRevision: 0,
      operationId: 'rename',
      operator: 'update_model_manifest',
      input: { name: '复核采购' },
    });
    await call('workspace.flush', { sessionId });
    expect((await readWorkspaceSnapshot(root)).document.manifest.name).toBe(
      '复核采购',
    );
    expect(await latest()).toMatchObject({ data: { report: null } });
    await call('model.undo', {
      sessionId,
      expectedRevision: 1,
      operationId: 'undo',
    });
    await call('workspace.flush', { sessionId });
    expect((await readWorkspaceSnapshot(root)).document).toEqual(document);
    expect(await report(2)).toMatchObject({
      data: { report: { blockCount: 0 } },
    });
  } finally {
    await host.shutdown(true);
    await rm(root, { recursive: true, force: true });
  }
});

it('checks the tracked procurement model without an interpreter', async () => {
  const outcome = await createSensorsEngine().runFullSensors({
    modelRoot: fixture,
  });
  expect(outcome.report.unavailableSensors).toEqual([]);
  expect(outcome.report.blockCount).toBe(0);
  expect(outcome.fmCheck?.valid).toBe(true);
  expect(outcome.keyData?.keyDataCount).toBeGreaterThan(0);
});
