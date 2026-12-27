import { vi } from 'vitest';
import type { EvidenceDesktopApi } from '@evidence/desktop-contracts/ipc';
import type { ModelingWorkbenchStart } from '@evidence/protocol/modeling';

type ModelingHistory = {
  id: string;
  updatedAt: string;
  truncated?: boolean;
  messages: { role: 'user' | 'assistant'; text: string }[];
};

export interface ModelingRequestSpy {
  starts: (ModelingWorkbenchStart & { handle: string })[];
  historyRequests: string[];
  restore: () => void;
}

export function spyModelingRequests(
  api: {
    projects: EvidenceDesktopApi['projects'];
    agentMock: { liveModel: () => { revision: number } | undefined };
  },
  options: { history?: readonly ModelingHistory[] } = {},
): ModelingRequestSpy {
  const original = api.projects.request.bind(api.projects);
  const starts: ModelingRequestSpy['starts'] = [];
  const historyRequests: string[] = [];
  const spy = vi
    .spyOn(api.projects, 'request')
    .mockImplementation(async (handle, method, params = {}) => {
      const revision = api.agentMock.liveModel()?.revision ?? 0;
      if (method === 'modeling.history') {
        historyRequests.push(handle);
        return {
          sessionId: handle,
          revision,
          data: { sessions: options.history ?? [] },
        } as never;
      }
      if (method === 'modeling.start') {
        starts.push({
          ...(params as ModelingWorkbenchStart),
          handle,
        });
        return {
          sessionId: handle,
          revision,
          data: {},
        } as never;
      }
      return original(handle, method, params);
    });
  return {
    starts,
    historyRequests,
    restore: () => spy.mockRestore(),
  };
}

export function captureRuntimeEvents(api: {
  projects: EvidenceDesktopApi['projects'];
}) {
  const listeners = new Set<(raw: unknown) => void>();
  const original = api.projects.onRuntimeEvent.bind(api.projects);
  api.projects.onRuntimeEvent = (listener) => {
    listeners.add(listener);
    const remove = original(listener);
    return () => {
      listeners.delete(listener);
      remove();
    };
  };
  return (raw: unknown) => {
    for (const listener of [...listeners]) listener(raw);
  };
}
