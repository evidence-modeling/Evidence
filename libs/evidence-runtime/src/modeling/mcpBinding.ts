import { randomUUID } from 'node:crypto';
import type { ModelingPort } from '@evidence/mcp/modeling';
import { MODELING_PROTOCOL_VERSION } from '@evidence/protocol/modeling';
import { openModelingWorkspace, type ModelingGrant } from './index.js';
import type { ActiveModelingEditor } from './workspace.js';

type BindingOptions = { clientId: string } & (
  | {
      kind: 'standalone';
      mode?: 'R' | 'W';
      selection?: string;
      now?: () => number;
    }
  | {
      kind: 'external';
      version: unknown;
      expires: number;
      isCurrent: () => boolean;
    }
);

/** Bind tools without forwarding host-only workspace capabilities. */
export async function bindWorkspaceMcp(
  root: string,
  editor: ActiveModelingEditor,
  options: BindingOptions,
): Promise<{ readonly port: ModelingPort; close(): void }> {
  const standalone = options.kind === 'standalone';
  const mode = standalone && options.mode === 'W' ? 'W' : 'R';
  const grant: ModelingGrant = {
    subject: standalone ? 'cli-modeler' : 'desktop-external',
    client: options.clientId,
    task: standalone ? randomUUID() : options.clientId,
    mode,
    contexts: 'all',
    createContexts: mode === 'W',
    expires: standalone ? Number.MAX_SAFE_INTEGER : options.expires,
    ...(standalone &&
      options.selection !== undefined && { selection: options.selection }),
  };
  const { port, close } = await openModelingWorkspace(
    root,
    standalone ? MODELING_PROTOCOL_VERSION : options.version,
    () => (standalone || options.isCurrent() ? grant : undefined),
    standalone ? options.now : undefined,
    { editor, requireRehearsal: true },
  );
  if (!standalone)
    return { port: { listTools: port.listTools, call: port.call }, close };

  let closed = false;
  return {
    port: {
      listTools: () => port.listTools(),
      async call(name, args, signal) {
        if (closed) throw Error('SESSION_CLOSED');
        return port.call(name, args, signal);
      },
    },
    close() {
      if (closed) return;
      closed = true;
      close();
    },
  };
}
