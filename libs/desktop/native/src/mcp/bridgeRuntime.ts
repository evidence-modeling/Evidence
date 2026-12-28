import type { WebContents } from 'electron';
import { startModelingHttp, type ModelingPort } from '@evidence/mcp/modeling';
import type { McpStatus } from '@evidence/desktop-contracts/mcpIpc';

export interface McpBridgeRuntimeOptions {
  /** The explicitly selected editor window; null when the choice is ambiguous. */
  selectSender: () => WebContents | null;
  /** Bind a read-only modeling port to the selected sender's current model session. */
  bindModeling: (sender: WebContents) => ModelingPort & { close(): void };
  publishStatus: (status: McpStatus) => void;
}

export interface McpBridgeRuntime {
  status: () => McpStatus;
  endpoint: string;
  token: string;
  setRegisteredClients: (registered: readonly string[]) => void;
  dispose: () => Promise<void>;
}

const revokedCodes: Record<string, true> = {
  MODELING_GRANT_REVOKED: true,
  'grant.invalid': true,
  INVALID_WORKSPACE_HANDLE: true,
  SESSION_CLOSED: true,
  WORKSPACE_CLOSE_IN_PROGRESS: true,
};

/** Bind the selected desktop sender at HTTP session initialization. */
export const startMcpBridgeRuntime = async ({
  selectSender,
  bindModeling,
  publishStatus,
}: McpBridgeRuntimeOptions): Promise<McpBridgeRuntime> => {
  let endpoint = '';
  let registeredClients: readonly string[] = [];
  let listening = true;
  let connections = 0;
  let calls = 0;
  let error: string | null = null;

  const status = (): McpStatus => ({
    listening,
    endpoint,
    connections,
    calls,
    registeredClients,
    error,
  });
  const publish = (): void => publishStatus(status());
  const publishQuietly = (): void => {
    try {
      publish();
    } catch {
      /* A closed window must not break an active MCP request. */
    }
  };
  function openPort(): ModelingPort & { close(): void } {
    const selected = selectSender();
    if (!selected || selected.isDestroyed()) {
      error = '桌面端没有选定可访问的编辑器窗口。';
      publishQuietly();
      throw new Error('Select an open Evidence editor and reconnect.');
    }
    const sender = selected;
    const binding = bindModeling(sender);
    let closed = false;
    function close() {
      if (closed) return;
      closed = true;
      sender.removeListener('destroyed', close);
      binding.close();
    }
    sender.once('destroyed', close);
    function check() {
      if (!closed && !sender.isDestroyed()) return;
      close();
      throw new Error('MODELING_GRANT_REVOKED');
    }
    return {
      listTools() {
        check();
        return binding.listTools();
      },
      async call(name, args, signal) {
        calls += 1;
        try {
          signal?.throwIfAborted();
          check();
          const result = await binding.call(name, args, signal);
          signal?.throwIfAborted();
          check();
          error = null;
          return result;
        } catch (failure) {
          const message =
            failure instanceof Error ? failure.message : '未知 MCP 错误。';
          error = message;
          if (Object.hasOwn(revokedCodes, message)) close();
          throw failure;
        } finally {
          publishQuietly();
        }
      },
      close,
    };
  }

  const server = await startModelingHttp(openPort, {
    onConnectionChange(active) {
      connections = active;
      publishQuietly();
    },
  });
  endpoint = server.endpoint;
  try {
    publish();
  } catch (failure) {
    await server.close();
    throw failure;
  }

  return {
    endpoint,
    token: server.token,
    status,
    setRegisteredClients(registered) {
      registeredClients = registered;
      publish();
    },
    dispose: async () => {
      if (!listening) return;
      listening = false;
      await server.close();
    },
  };
};
