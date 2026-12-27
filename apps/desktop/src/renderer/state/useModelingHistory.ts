import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { ModelingHistorySession } from './modelingHistoryTypes';

const historySchema = z.object({
  sessions: z.array(
    z.object({
      id: z.string(),
      updatedAt: z.string(),
      truncated: z.boolean().optional(),
      messages: z.array(
        z.object({
          role: z.enum(['user', 'assistant']),
          text: z.string(),
        }),
      ),
    }),
  ),
});

export type { ModelingHistorySession };

interface HistoryState {
  handle: string;
  sessions: ModelingHistorySession[];
  loading: boolean;
  error: string | null;
}

export function useModelingHistory(handle: string, connected: boolean) {
  const [state, setState] = useState<HistoryState>({
    handle,
    sessions: [],
    loading: false,
    error: null,
  });
  useEffect(() => {
    let active = true;
    if (!connected || !handle) {
      setState({ handle, sessions: [], loading: false, error: null });
      return;
    }
    setState({ handle, sessions: [], loading: true, error: null });
    void window.evidenceAPI.projects
      .request(handle, 'modeling.history', {})
      .then((result) => {
        if (!active) return;
        const envelope = result as {
          sessionId?: unknown;
          data?: unknown;
        };
        if (envelope?.sessionId !== handle) throw Error('INVALID_SESSION');
        const parsed = historySchema.parse(envelope.data);
        if (active)
          setState({
            handle,
            sessions: parsed.sessions,
            loading: false,
            error: null,
          });
      })
      .catch(() => {
        if (active)
          setState({
            handle,
            sessions: [],
            loading: false,
            error: '无法读取历史会话。',
          });
      });
    return () => {
      active = false;
    };
  }, [connected, handle]);
  return state.handle === handle
    ? state
    : { handle, sessions: [], loading: false, error: null };
}
