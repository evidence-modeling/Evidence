import type { ModelingPort } from '@evidence/mcp/modeling';
import { openEditor } from './editor.js';
import { bindWorkspaceMcp } from './modeling/mcpBinding.js';

export interface StandaloneMcpOptions {
  /** Explicit trusted command-mode opt-in; default is discussion-only R. */
  mode?: 'R' | 'W';
  selection?: string;
  now?: () => number;
}

export interface StandaloneMcp {
  readonly port: Required<ModelingPort>;
  close(): Promise<void>;
}

/** Own a workspace lease for a direct CLI modeling session. */
export async function openStandaloneMcp(
  root: string,
  options: StandaloneMcpOptions = {},
): Promise<StandaloneMcp> {
  const editor = await openEditor(root);
  try {
    const binding = await bindWorkspaceMcp(root, editor.modeling, {
      ...options,
      kind: 'standalone',
      clientId: editor.state().sessionId,
    });
    let closing: Promise<void> | undefined;
    return {
      port: binding.port,
      close() {
        // Let close retry if saving fails; revoke tools after the lease closes.
        return (closing ??= editor
          .close()
          .then(binding.close, (error: unknown) => {
            closing = undefined;
            throw error;
          }));
      },
    };
  } catch (error) {
    await editor.close(true);
    throw error;
  }
}
