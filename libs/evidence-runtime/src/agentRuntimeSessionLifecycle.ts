import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  EVIDENCE_PROMPT_SECTIONS,
  type BuiltinPiLaunchConfig,
  type PiAgentSession,
  type PiAgentSessionOptions,
  type TurnTrace,
} from '@evidence/agent';
import type { AgentSessionState } from '@evidence/agent/browser';
import {
  createMcpBearerToken,
  MCP_BEARER_TOKEN_ENV,
  MCP_HTTP_URL_ENV,
} from '@evidence/mcp';
import { workspacePaths } from '@evidence/model-io';
import { AI_NOT_CONFIGURED } from '@evidence/protocol/agent';

export type TurnAccess = 'read-only' | 'scoped-write' | 'write';

type ActiveSession = {
  client: PiAgentSession;
  token: string;
  access?: TurnAccess;
  close: (cancel?: boolean) => Promise<void>;
};
type Opening = {
  candidate?: ActiveSession;
  promise: Promise<AgentSessionState>;
  interrupt: () => void;
};

const unconfiguredAgentSessionState = (
  rootPath: string,
): AgentSessionState => ({
  rootPath,
  phase: 'unconfigured',
});

const notConfiguredMessage = `${AI_NOT_CONFIGURED}: 请配置 AI 对话引擎。`;
export const cancelledMessage = '访谈已取消。';

export function createAgentSessionLifecycle(
  {
    rootPath,
    sessionFactory,
    sessionDirectory,
    resolveLaunchSpec,
    mcpLaunch,
    mcpEndpoint,
  }: {
    rootPath: string;
    sessionFactory: (options: PiAgentSessionOptions) => PiAgentSession;
    sessionDirectory?: string;
    resolveLaunchSpec?: (
      sessionDirectory: string,
    ) => Promise<BuiltinPiLaunchConfig>;
    mcpLaunch?: { command: string; args: string[] };
    mcpEndpoint?: string | (() => string | undefined);
  },
  {
    isDisposed,
    hasActiveTurn,
    publishSessionState,
    recordTrace,
  }: {
    isDisposed: () => boolean;
    hasActiveTurn: () => boolean;
    publishSessionState: (state: AgentSessionState) => void;
    recordTrace: (token: string, trace: TurnTrace) => void;
  },
) {
  let sessionId: string | undefined;
  let generation = 0;
  let session: ActiveSession | undefined;
  let opening: Opening | undefined;
  // Never open the same Pi transcript while its previous writer is closing.
  let releasing: Promise<void> | undefined;
  const initialState = unconfiguredAgentSessionState(rootPath);
  let sessionState = initialState;
  const publishState = (next: AgentSessionState) => {
    sessionState = next;
    if (!isDisposed()) {
      try {
        publishSessionState(next);
      } catch {
        // The window can close before a broadcast; getSessionState retains the snapshot.
      }
    }
    return next;
  };

  const isCurrent = (current: number) =>
    !isDisposed() && generation === current;
  const checkGeneration = (current: number) => {
    if (!isCurrent(current)) throw new Error(cancelledMessage);
  };
  const startSession = async (current: number, pending: Opening) => {
    if (releasing) await releasing;
    checkGeneration(current);
    const directory =
      sessionDirectory ?? path.join(workspacePaths(rootPath).cache, 'sessions');
    const config = await resolveLaunchSpec?.(directory);
    checkGeneration(current);
    if (!config) throw new Error(notConfiguredMessage);
    const endpoint =
      typeof mcpEndpoint === 'function' ? mcpEndpoint() : mcpEndpoint;
    if (!mcpLaunch || !endpoint) throw new Error('MCP 工具入口不可用。');
    const token = createMcpBearerToken();
    const client = sessionFactory({
      cwd: rootPath,
      config,
      sessionId,
      resumeLatest: sessionDirectory !== undefined,
      instructions: Object.values(EVIDENCE_PROMPT_SECTIONS),
      mcpServers: [
        {
          name: 'evidence-mcp',
          ...mcpLaunch,
          env: [
            { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
            { name: MCP_HTTP_URL_ENV, value: endpoint },
            { name: MCP_BEARER_TOKEN_ENV, value: token },
          ],
        },
      ],
      onTurnTrace: (trace) => {
        if (isCurrent(current)) recordTrace(token, trace);
      },
    });
    let release: Promise<void> | undefined;
    const created: ActiveSession = {
      client,
      token,
      close: (cancel) =>
        (release ??= (async () => {
          try {
            if (cancel) {
              const stopTimer = new AbortController();
              try {
                await Promise.race([
                  client.abort().catch(() => undefined),
                  delay(2_000, undefined, {
                    ref: false,
                    signal: stopTimer.signal,
                  }),
                ]);
              } finally {
                stopTimer.abort();
              }
            }
          } finally {
            await client.dispose();
          }
        })()),
    };
    pending.candidate = created;
    try {
      await client.start();
      checkGeneration(current);
      sessionId = client.getSessionId();
      session = created;
      return publishState({ ...initialState, phase: 'ready' });
    } catch (error) {
      const stopped = created.close();
      if (isCurrent(current)) releasing = stopped;
      await stopped;
      throw error;
    }
  };

  const warm = ({ force = false } = {}): Promise<AgentSessionState> => {
    if (isDisposed()) return Promise.resolve(sessionState);
    if (opening) return opening.promise;
    if (session && (!force || hasActiveTurn()))
      return Promise.resolve(sessionState);
    if (session) void retireSession().catch(() => undefined);
    const current = generation;
    const interrupted = Promise.withResolvers<void>();
    const pending: Opening = {
      interrupt: interrupted.resolve,
      promise: Promise.race([
        interrupted.promise,
        Promise.resolve().then(() => startSession(current, pending)),
      ])
        .then((state) => state ?? sessionState)
        .catch((error: unknown) => {
          if (!isCurrent(current)) return sessionState;
          const message =
            error instanceof Error ? error.message : '无法启动 Pi 会话。';
          if (message.startsWith(AI_NOT_CONFIGURED))
            return publishState(initialState);
          return publishState({
            ...initialState,
            phase: 'error',
            error: message,
          });
        })
        .finally(() => {
          if (opening === pending) opening = undefined;
        }),
    };
    opening = pending;
    publishState({ ...initialState, phase: 'warming' });
    return pending.promise;
  };

  const retireSession = (cancel = false) => {
    ++generation;
    const pending = opening;
    const previous = session ?? pending?.candidate;
    session = opening = undefined;
    pending?.interrupt();
    if (previous) releasing = previous.close(cancel);
    return releasing ?? Promise.resolve();
  };

  const ensureReady = async (access: TurnAccess, signal: AbortSignal) => {
    // Rotate session-bound MCP credentials before changing write authority.
    if (
      session?.access &&
      (session.access !== access || access === 'scoped-write')
    )
      void retireSession().catch(() => undefined);
    const current = generation;
    if (!session) await warm();
    signal.throwIfAborted();
    checkGeneration(current);
    if (!session) throw new Error(sessionState.error ?? notConfiguredMessage);
    return session;
  };
  const ownsToken = (token: string) =>
    !isDisposed() &&
    (session?.token === token || opening?.candidate?.token === token);

  return {
    activeToken: () => session?.token,
    isActive: (candidate: ActiveSession) => session === candidate,
    getSessionState: () => sessionState,
    clearState: () => publishState(initialState),
    warm,
    retireSession,
    ensureReady,
    ownsToken,
  };
}
