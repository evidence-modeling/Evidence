import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startModelingHttp } from '@evidence/mcp/modeling';
import {
  startDesktopMcpBridge,
  type DesktopMcpBridgeOptions,
} from './desktopMcpBridge.js';

let home: string;
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  homedir: () => home,
}));
vi.mock('@evidence/mcp/modeling', async (original) => ({
  ...(await original<typeof import('@evidence/mcp/modeling')>()),
  startModelingHttp: vi.fn(),
}));
const close = vi.fn(async () => undefined);
const ipc = {
  handle: vi.fn(),
  removeHandler: vi.fn(),
};
const publishStatus = vi.fn();
const authorize = vi.fn(async () => true);
const boundClose = vi.fn();
const start = (options: Partial<DesktopMcpBridgeOptions> = {}) =>
  startDesktopMcpBridge({
    ipcMain: ipc as unknown as DesktopMcpBridgeOptions['ipcMain'],
    selectSender: () =>
      Object.assign(new EventEmitter(), { isDestroyed: () => false }) as never,
    bindModeling: () => ({
      listTools: () => [],
      call: async () => ({}),
      close: boundClose,
    }),
    publishStatus,
    authorize,
    platform: 'darwin',
    backupDirectory: path.join(home, 'backups'),
    cliEntry: 'cli.js',
    executablePath: 'electron',
    legacyEntry: 'legacy.js',
    ...options,
  });
beforeEach(async () => {
  vi.clearAllMocks();
  home = await mkdtemp(path.join(tmpdir(), 'bridge-'));
  vi.mocked(startModelingHttp).mockResolvedValue({
    endpoint: 'http://127.0.0.1:1234/modeling',
    token: 'a'.repeat(43),
    close,
  });
});
afterEach(() => rm(home, { recursive: true, force: true }));

it('unwinds partial IPC setup and closes the listener when startup fails', async () => {
  ipc.handle.mockImplementationOnce(() => {
    throw Error('occupied');
  });
  await expect(start()).rejects.toThrow('occupied');
  expect(ipc.removeHandler).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it('closes HTTP if the initial status cannot be delivered', async () => {
  await expect(
    start({
      publishStatus: () => {
        throw Error('lost window');
      },
    }),
  ).rejects.toThrow('lost window');
  expect(close).toHaveBeenCalledOnce();
});

it('serves the v2 modeling endpoint and disposes listener and IPC once', async () => {
  const bridge = await start();
  const [_openPort, hooks] = vi.mocked(startModelingHttp).mock.calls[0]!;
  hooks?.onConnectionChange?.(1);
  expect(publishStatus).toHaveBeenLastCalledWith(
    expect.objectContaining({ connections: 1 }),
  );
  await Promise.all([bridge.dispose(), bridge.dispose()]);
  expect(close).toHaveBeenCalledOnce();
  expect(ipc.removeHandler).toHaveBeenCalledWith('evidence:mcp:status');
});

it('leaves clients untouched on ordinary startup and tracks partial registration and restore', async () => {
  const cursor = path.join(home, '.cursor', 'mcp.json');
  const claude = path.join(
    home,
    'Library',
    'Application Support',
    'Claude',
    'claude_desktop_config.json',
  );
  for (const file of [cursor, claude])
    await mkdir(path.dirname(file), { recursive: true });
  await writeFile(cursor, '{}');
  await writeFile(claude, '{');
  const bridge = await start();
  try {
    expect(authorize).not.toHaveBeenCalled();
    expect(await readFile(cursor, 'utf8')).toBe('{}');
    authorize.mockResolvedValueOnce(false);
    expect((await bridge.register()).skipped).toEqual(['Cursor']);
    expect(await bridge.register()).toMatchObject({
      updated: ['Cursor'],
      failed: [{ client: 'Claude Desktop' }],
    });
    expect(publishStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({ registeredClients: ['Cursor'] }),
    );
    expect(await bridge.restore()).toEqual([
      { client: 'Cursor', status: 'restored' },
      { client: 'Claude Desktop', status: 'failed' },
    ]);
    expect(publishStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({ registeredClients: [] }),
    );
    expect(await readFile(claude, 'utf8')).toBe('{');
  } finally {
    await bridge.dispose();
  }
});

it('uses isolated startup authorization only once and asks again for menu requests', async () => {
  await mkdir(path.join(home, '.cursor'));
  const initial = vi.fn(async () => false);
  const bridge = await start({ authorizeInitialRegistration: initial });
  try {
    await bridge.register();
    expect(initial).toHaveBeenCalledOnce();
    expect(authorize).toHaveBeenCalledOnce();
  } finally {
    await bridge.dispose();
  }
});
