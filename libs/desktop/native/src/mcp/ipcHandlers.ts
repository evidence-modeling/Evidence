import type { IpcMain } from 'electron';
import { EVIDENCE_MCP_IPC_CHANNELS } from '@evidence/desktop-contracts/mcpIpc';
import type { McpBridgeRuntime } from './bridgeRuntime.js';

/** Exposes bridge status to the header; modeling calls never round-trip through a renderer. */
export const registerMcpIpc = ({
  runtime,
  ipcMain,
}: {
  ipcMain: Pick<IpcMain, 'handle' | 'removeHandler'>;
  runtime: Pick<McpBridgeRuntime, 'status'>;
}): { dispose: () => void } => {
  ipcMain.handle(EVIDENCE_MCP_IPC_CHANNELS.status, () => runtime.status());
  return {
    dispose: () => {
      ipcMain.removeHandler(EVIDENCE_MCP_IPC_CHANNELS.status);
    },
  };
};
