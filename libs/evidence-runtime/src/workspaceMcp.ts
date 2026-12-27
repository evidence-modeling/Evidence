import { randomUUID } from 'node:crypto';
import type { ModelingPort } from '@evidence/mcp/modeling';
import { MODELING_PROTOCOL_VERSION } from '@evidence/protocol/modeling';
import { openEditor } from './editor.js';
import { openModelingWorkspace, type ModelingGrant } from './modeling/index.js';

export interface StandaloneMcpOptions {
  /** Explicit trusted command-mode opt-in; default is discussion-only R. */
  mode?: 'R' | 'W';
  selection?: string;
  now?: () => number;
  budget?: ModelingGrant['budget'];
}

export interface StandaloneMcp {
  readonly port: ModelingPort;
  close(): Promise<void>;
}

/** Own a workspace lease for a direct CLI v2 stdio session. */
export async function openStandaloneMcp(
  root: string,
  options: StandaloneMcpOptions = {},
): Promise<StandaloneMcp> {
  const mode = options.mode === 'W' ? 'W' : 'R';
  const now = options.now ?? Date.now;
  const editor = await openEditor(root);
  let closed = false;
  let closing: Promise<void> | undefined;
  const task = randomUUID();
  const client = editor.state().sessionId;
  const grant: ModelingGrant = {
    subject: 'cli-modeler',
    client,
    task,
    mode,
    contexts: 'all',
    createContexts: mode === 'W',
    expires: Number.MAX_SAFE_INTEGER,
    ...(options.selection !== undefined && { selection: options.selection }),
    ...(options.budget !== undefined && { budget: options.budget }),
  };
  try {
    const host = await openModelingWorkspace(
      root,
      MODELING_PROTOCOL_VERSION,
      () => (closed ? undefined : grant),
      now,
      { editor: editor.modeling },
    );
    const port: ModelingPort = {
      listTools: () => (closed ? [] : host.port.listTools()),
      async call(name, args, signal) {
        if (closed) throw new Error('SESSION_CLOSED');
        return host.port.call(name, args, signal);
      },
    };
    return {
      port,
      close() {
        if (closing) return closing;
        closing = (async () => {
          try {
            await editor.close();
          } catch (error) {
            closing = undefined;
            throw error;
          }
          if (!closed) {
            closed = true;
            host.close();
          }
        })();
        return closing;
      },
    };
  } catch (error) {
    closed = true;
    await editor.close(true);
    throw error;
  }
}
