import type {
  EvidenceAgentApi,
  SensorReport,
  SensorReportPayload,
} from '@evidence/desktop-contracts/agentIpc';
import type { Method } from '@evidence/protocol';
import type { RuntimeEvent } from '../main/cliHost';
import type { workspaceBridge } from '../workspaceBridge';

function listeners<T>() {
  const callbacks = new Set<(v: T) => void>();
  return {
    subscribe(fn: (v: T) => void) {
      callbacks.add(fn);
      return () => {
        callbacks.delete(fn);
      };
    },
    emit(v: T) {
      for (const cb of callbacks) cb(v);
    },
  };
}

/**
 * Tracks the window's current workspace binding and exposes deterministic
 * diagnostics. Assistant work goes exclusively through projects.request and
 * the modeling workbench events.
 */
export function agentClient(bridge: ReturnType<typeof workspaceBridge>) {
  let current:
    | { rootPath: string; handle: string; revision: number }
    | undefined;
  const reports = listeners<SensorReportPayload>();

  bridge.subscribe((raw) => {
    const message = raw as
      | RuntimeEvent
      | { type: 'disconnected'; sessionId: string };
    if (!current || message.sessionId !== current.handle) return;
    if (message.type === 'disconnected') {
      current = undefined;
      return;
    }
    if (message.type === 'applied')
      current.revision = Math.max(current.revision, message.revision);
    if (message.type === 'progress') {
      const report = message.data.report;
      if (report && typeof report === 'object')
        reports.emit({
          rootPath: current.rootPath,
          persistenceId: message.sessionId,
          report: report as unknown as SensorReport,
        });
    }
  });

  function owner(root: string) {
    if (!current || root !== current.rootPath)
      throw Error('INVALID_WORKSPACE_HANDLE');
    return current;
  }

  async function query<T>(
    root: string,
    method: Method,
    params: Record<string, unknown> = {},
    expectedRevision?: number,
  ) {
    const binding = owner(root);
    if (expectedRevision !== undefined && binding.revision !== expectedRevision)
      throw Error('REVISION_CONFLICT');
    const result = (await bridge.request(binding.handle, method, params)) as {
      revision: number;
      data: T;
    };
    if (
      current !== binding ||
      result.revision < binding.revision ||
      (expectedRevision !== undefined &&
        (binding.revision !== expectedRevision ||
          result.revision !== expectedRevision))
    )
      throw Error('STALE_RESPONSE');
    return result.data;
  }

  const api: EvidenceAgentApi = {
    async triggerSensors({ rootPath, persistenceId, revision, scopeRefs }) {
      if (owner(rootPath).handle !== persistenceId)
        throw Error('INVALID_WORKSPACE_HANDLE');
      return (
        await query<{ report: SensorReport }>(
          rootPath,
          'sensors.run',
          { revision, scope: scopeRefs },
          revision,
        )
      ).report;
    },
    async latestReport({ rootPath, persistenceId }) {
      if (owner(rootPath).handle !== persistenceId)
        throw Error('INVALID_WORKSPACE_HANDLE');
      return (
        await query<{ report: SensorReport | null }>(rootPath, 'sensors.latest')
      ).report;
    },
    onReport: reports.subscribe,
  };

  return {
    api,
    owner,
    query,
    bind(rootPath: string, handle: string, revision: number) {
      current = { rootPath, handle, revision };
    },
  };
}
