import { ipcMain } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpStatus } from '@evidence/desktop-contracts/mcpIpc';
import type { McpBridgeRuntime } from './bridgeRuntime.js';

const handlers = new Map<string, (...args: unknown[]) => unknown>();

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    },
    removeHandler: (channel: string) => {
      handlers.delete(channel);
    },
  },
}));

const { registerMcpIpc } = await import('./ipcHandlers.js');

const status: McpStatus = {
  listening: true,
  endpoint: 'http://127.0.0.1:1234/modeling',
  connections: 0,
  calls: 0,
  registeredClients: [],
  error: null,
};

describe('registerMcpIpc', () => {
  beforeEach(() => {
    handlers.clear();
  });

  it('answers the status pull the header makes on mount and unregisters on dispose', async () => {
    const registration = registerMcpIpc({
      ipcMain,
      runtime: { status: () => status } satisfies Pick<
        McpBridgeRuntime,
        'status'
      >,
    });
    expect(await handlers.get('evidence:mcp:status')?.()).toEqual(status);
    registration.dispose();
    expect(handlers.size).toBe(0);
  });
});
