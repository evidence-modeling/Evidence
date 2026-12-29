import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { simulationReadPolicy } from './simulationReadPolicy.js';

it('accepts only the exact simulated grant outside the workspace and observes revocation', async () => {
  const dir = await realpath(
    await mkdtemp(path.join(tmpdir(), 'simulation-read-')),
  );
  const workspace = path.join(dir, 'project');
  const file = path.join(dir, 'host.json');
  const simulation = { modelId: 'lesson', storyId: 'buy' };
  const record = {
    actorRef: 'reader',
    actor: 'lin',
    target: { type: 'article', id: 'chapter' },
    entitlement: { type: 'right', id: 'right-1', data: { status: 'active' } },
  };
  const request = { ...record, simulation, inputs: {} };
  const grant = JSON.stringify({ workspace, ...simulation, ...record });
  try {
    await mkdir(workspace);
    vi.stubEnv('EVIDENCE_SIMULATION_READ_GRANT', file);
    const allow = simulationReadPolicy(workspace)!;
    expect(allow(request)).toBe(false);
    await writeFile(file, '{');
    expect(allow(request)).toBe(false);
    await writeFile(file, grant);
    expect(allow(request)).toBe(true);
    for (const change of [
      { simulation: undefined },
      { simulation: { ...simulation, storyId: 'other' } },
      { actor: 'other' },
      { actorRef: 'editor' },
      { target: { ...record.target, id: 'other' } },
      { entitlement: { ...record.entitlement, data: { status: 'expired' } } },
    ])
      expect(allow({ ...request, ...change })).toBe(false);
    expect(simulationReadPolicy(dir)!(request)).toBe(false);
    await rm(file);
    expect(allow(request)).toBe(false);
    const authored = path.join(workspace, 'forged.json');
    await writeFile(authored, grant);
    vi.stubEnv('EVIDENCE_SIMULATION_READ_GRANT', authored);
    expect(simulationReadPolicy(workspace)!(request)).toBe(false);
    if (process.platform !== 'win32') {
      await symlink(authored, file);
      expect(allow(request)).toBe(false);
    }
  } finally {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
});
