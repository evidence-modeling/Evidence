import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  CallToolRequestSchema,
  CancelledNotificationSchema,
  ErrorCode,
  InitializeRequestSchema,
  InitializeResultSchema,
  LATEST_PROTOCOL_VERSION,
  ListToolsRequestSchema,
  McpError,
  SUPPORTED_PROTOCOL_VERSIONS,
  isInitializeRequest,
  isJSONRPCRequest,
  type RequestId,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';

export const MCP_HTTP_URL_ENV = 'EVIDENCE_MCP_HTTP_URL';
export const MCP_BEARER_TOKEN_ENV = 'EVIDENCE_MCP_BEARER_TOKEN';

const modelingVersion = 3;
export const MODELING_MCP_VERSION_HEADER = 'Evidence-Modeling-Version';
export const MODELING_MCP_VERSION_HEADER_VALUE = String(modelingVersion);
export const MODELING_MCP_CAPABILITIES = {
  experimental: { 'evidence/modeling': { version: modelingVersion } },
};
const serverInfo = {
  name: 'evidence-modeling',
  version: `${modelingVersion}.0.0`,
};
const capabilities = { ...MODELING_MCP_CAPABILITIES, tools: {} };
const versionError = () =>
  new McpError(
    ErrorCode.InvalidParams,
    `Evidence modeling protocol version ${modelingVersion} is required. Upgrade the client and reconnect.`,
    {
      code: 'unsupported_modeling_version',
      supportedVersions: [modelingVersion],
    },
  );

export interface ModelingToolDefinition {
  name: string;
  description: string;
  inputSchema: object;
  outputSchema: object;
  annotations: { readOnlyHint: boolean };
}

/** The host binds this port to a grant and owns modeling validation and authorization. */
export interface ModelingPort {
  isAuthorized?(): boolean;
  listTools(): ModelingToolDefinition[];
  call(name: string, args: unknown, signal?: AbortSignal): Promise<unknown>;
}

/** Only these explicitly public validation paths cross the transport boundary. */
export class ModelingMcpRequestError extends Error {
  readonly code: 'unknown_tool' | 'invalid_arguments';
  readonly issues?: readonly { path: readonly (string | number)[] }[];

  constructor(
    code: ModelingMcpRequestError['code'],
    issues?: ModelingMcpRequestError['issues'],
  ) {
    super(
      code === 'unknown_tool'
        ? 'Unknown modeling tool'
        : 'Invalid tool arguments',
    );
    this.code = code;
    this.issues = issues;
  }
}

const internalError = () =>
  Object.assign(new Error('Modeling request failed.'), {
    code: ErrorCode.InternalError,
  });

function toolError(error: unknown) {
  if (!(error instanceof ModelingMcpRequestError)) return internalError();
  return Object.assign(new Error(error.message), {
    code: ErrorCode.InvalidParams,
    data: {
      code: error.code,
      ...(error.issues && {
        issues: error.issues.map(({ path }) => ({ path })),
      }),
    },
  });
}

// HTTP cancellations arrive on another POST. Settle the SDK response even if
// the port has entered work that cannot stop at the point of cancellation.
async function callHttpTool(
  port: ModelingPort,
  name: string,
  args: unknown,
  id: RequestId,
  signal: AbortSignal,
  active: Map<RequestId, AbortController>,
) {
  if (active.has(id)) {
    throw new ModelingMcpRequestError('invalid_arguments');
  }
  signal.throwIfAborted();
  const controller = new AbortController();
  const callSignal = AbortSignal.any([controller.signal, signal]);
  const cancelled = Promise.withResolvers<never>();
  const stop = () => cancelled.reject(internalError());
  callSignal.addEventListener('abort', stop, { once: true });
  active.set(id, controller);
  try {
    return await Promise.race([
      port.call(name, args, callSignal),
      cancelled.promise,
    ]);
  } finally {
    callSignal.removeEventListener('abort', stop);
    active.delete(id);
  }
}

function createServerForPort(
  openPort: () => ModelingPort,
  activeHttpCalls?: Map<RequestId, AbortController>,
  versionHeader?: string | string[],
): Server {
  const mcp = new Server(serverInfo, { capabilities });
  let port: ModelingPort | undefined;
  mcp.setRequestHandler(InitializeRequestSchema, ({ params }) => {
    if (port)
      throw new McpError(
        ErrorCode.InvalidRequest,
        'Session already initialized.',
      );
    const requested = params.capabilities.experimental?.['evidence/modeling'];
    if (
      (versionHeader !== undefined &&
        versionHeader !== MODELING_MCP_VERSION_HEADER_VALUE) ||
      (requested === undefined
        ? versionHeader !== MODELING_MCP_VERSION_HEADER_VALUE
        : !('version' in requested) || requested.version !== modelingVersion)
    )
      throw versionError();
    try {
      port = openPort();
    } catch {
      throw new McpError(
        ErrorCode.InternalError,
        'Evidence modeling session unavailable. Select an open editor and reconnect.',
      );
    }
    return {
      protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(
        params.protocolVersion,
      )
        ? params.protocolVersion
        : LATEST_PROTOCOL_VERSION,
      capabilities,
      serverInfo,
    };
  });
  mcp.setRequestHandler(ListToolsRequestSchema, () => {
    if (!port) throw versionError();
    try {
      // The port supplies MCP object schemas generated from its negotiated contract.
      return { tools: port.listTools() as Tool[] };
    } catch {
      throw internalError();
    }
  });
  mcp.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    if (!port) throw versionError();
    try {
      extra.signal.throwIfAborted();
      const args = params.arguments ?? {};
      const output = activeHttpCalls
        ? await callHttpTool(
            port,
            params.name,
            args,
            extra.requestId,
            extra.signal,
            activeHttpCalls,
          )
        : await port.call(params.name, args, extra.signal);
      if (!output || typeof output !== 'object' || Array.isArray(output)) {
        throw internalError();
      }
      return {
        structuredContent: output as Record<string, unknown>,
        content: [{ type: 'text', text: JSON.stringify(output) }],
      };
    } catch (error) {
      throw toolError(error);
    }
  });
  if (activeHttpCalls) {
    mcp.setNotificationHandler(CancelledNotificationSchema, ({ params }) => {
      if (params.requestId !== undefined) {
        activeHttpCalls.get(params.requestId)?.abort();
      }
    });
  }
  return mcp;
}

export function createModelingMcpServer(port: ModelingPort): Server {
  return createServerForPort(() => port);
}

export interface ModelingHttpHooks {
  onConnectionChange?: (active: number) => void;
}

/** The bearer is required on every request; each initialized session owns its bound port. */
export async function startModelingHttp(
  source: ModelingPort | (() => ModelingPort & { close(): void }),
  hooks: ModelingHttpHooks = {},
) {
  const token = randomBytes(32).toString('base64url');
  const tokenBytes = Buffer.from(token);
  type Session = {
    transport: StreamableHTTPServerTransport;
    close(): Promise<void>;
  };
  const sessions = new Map<string, Session>();
  const opening = new Set<Session>();
  let closing: Promise<void> | undefined;
  let activeRequests = 0;
  let host = '';
  const notifyConnection = (activeCount: number) => {
    try {
      hooks.onConnectionChange?.(activeCount);
    } catch {
      /* Status presentation cannot change listener state. */
    }
  };
  const server = createServer({ requestTimeout: 30_000 }, (req, res) => {
    if (req.headers.host !== host || req.headers.origin !== undefined) {
      res.writeHead(403).end();
      return;
    }
    if (req.url !== '/modeling') {
      res.writeHead(404).end();
      return;
    }
    const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(
      req.headers.authorization ?? '',
    )?.[1];
    if (!bearer || !timingSafeEqual(Buffer.from(bearer), tokenBytes)) {
      res.writeHead(401, { 'www-authenticate': 'Bearer' }).end();
      return;
    }
    const id = req.headers['mcp-session-id'];
    const existing = typeof id === 'string' ? sessions.get(id) : undefined;
    if (id !== undefined && !existing) {
      res.writeHead(404).end();
      return;
    }
    if (!existing && req.method !== 'POST') {
      res.writeHead(400).end();
      return;
    }
    if (closing || (!existing && sessions.size + opening.size >= 64)) {
      res.writeHead(503).end();
      return;
    }

    const counted = req.method === 'POST';
    if (counted) notifyConnection(++activeRequests);
    let fresh: Session | undefined;
    let accepted = false;
    void (async () => {
      let current = existing;
      if (!current) {
        const active = new Map<RequestId, AbortController>();
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: randomUUID,
        });
        const rawVersion =
          req.headers[MODELING_MCP_VERSION_HEADER.toLowerCase()];
        let release: (() => void) | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const mcp = createServerForPort(
          () => {
            const lease = typeof source === 'function' ? source() : undefined;
            release = lease && (() => lease.close());
            accepted = true;
            opening.delete(session);
            sessions.set(transport.sessionId!, session);
            timer = setTimeout(() => void session.close(), 15 * 60_000).unref();
            return lease ?? (source as ModelingPort);
          },
          active,
          rawVersion,
        );
        const session: Session = {
          transport,
          close: () => mcp.close().catch(() => undefined),
        };
        mcp.onclose = () => {
          clearTimeout(timer);
          if (transport.sessionId) sessions.delete(transport.sessionId);
          opening.delete(session);
          for (const controller of active.values()) controller.abort();
          release?.();
        };
        current = fresh = session;
        opening.add(session);
        await mcp.connect(transport);
      }
      res.once('close', () => {
        if (!res.writableFinished && counted) void current.close();
      });
      await current.transport.handleRequest(req, res);
    })()
      .catch(() => {
        if (!res.headersSent) res.writeHead(500);
        if (!res.writableEnded) res.end();
      })
      .finally(async () => {
        if (fresh && !accepted) await fresh.close();
        if (counted) notifyConnection(--activeRequests);
      });
  });

  const listening = Promise.withResolvers<void>();
  server.once('error', listening.reject);
  server.listen(0, '127.0.0.1', listening.resolve);
  await listening.promise;
  server.off('error', listening.reject);
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Modeling MCP loopback listener unavailable.');
  }
  host = `127.0.0.1:${address.port}`;
  return {
    endpoint: `http://${host}/modeling`,
    token,
    close: () => {
      if (!closing) {
        const stopped = Promise.withResolvers<void>();
        closing = stopped.promise;
        server.close((error) =>
          error ? stopped.reject(error) : stopped.resolve(),
        );
        for (const session of [...sessions.values(), ...opening])
          void session.close();
        server.closeAllConnections();
      }
      return closing;
    },
  };
}

/** Stdio has no HTTP credentials; the spawning host supplies the already-bound port. */
export async function runModelingStdio(port: ModelingPort): Promise<void> {
  const mcp = createModelingMcpServer(port);
  const stopped = Promise.withResolvers<void>();
  const stop = () => stopped.resolve();
  process.stdin.once('end', stop);
  process.stdin.once('close', stop);
  mcp.onclose = stop;
  mcp.onerror = stop;
  try {
    await mcp.connect(new StdioServerTransport());
    if (!process.stdin.readableEnded && !process.stdin.destroyed) {
      await stopped.promise;
    }
  } finally {
    process.stdin.off('end', stop);
    process.stdin.off('close', stop);
    await mcp.close();
  }
}

/** Forward standard JSON-RPC between a stdio-only MCP client and the authorized desktop endpoint. */
export async function runModelingBridgeStdio({
  endpoint,
  token,
}: {
  endpoint: string;
  token: string;
}): Promise<void> {
  const url = new URL(endpoint);
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.username ||
    url.password ||
    url.pathname !== '/modeling' ||
    url.search ||
    url.hash
  )
    throw new Error('Expected an Evidence modeling MCP loopback URL.');
  const remote = new StreamableHTTPClientTransport(url, {
    requestInit: {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
    },
  });
  const local = new StdioServerTransport();
  let stop: () => void = () => undefined;
  const stopped = new Promise<void>((resolve) => {
    stop = resolve;
  });
  process.stdin.once('end', stop);
  local.onerror = stop;
  local.onclose = stop;
  remote.onclose = stop;
  remote.onmessage = (message) => {
    if ('result' in message && initializing === message.id) {
      const result = InitializeResultSchema.safeParse(message.result);
      if (result.success)
        remote.setProtocolVersion(result.data.protocolVersion);
    }
    void local.send(message).catch(stop);
  };
  let initializing: RequestId | undefined;
  local.onmessage = (message) => {
    const initializingRequest =
      isJSONRPCRequest(message) && isInitializeRequest(message);
    if (initializingRequest) initializing = message.id;
    const request =
      initializingRequest &&
      message.params.capabilities.experimental?.['evidence/modeling'] ===
        undefined
        ? {
            ...message,
            params: {
              ...message.params,
              capabilities: {
                ...message.params.capabilities,
                experimental: {
                  ...message.params.capabilities.experimental,
                  ...MODELING_MCP_CAPABILITIES.experimental,
                },
              },
            },
          }
        : message;
    void remote.send(request).catch(() => {
      if (isJSONRPCRequest(message)) {
        void local
          .send({
            jsonrpc: '2.0',
            id: message.id,
            error: {
              code: -32603,
              message: 'Evidence desktop modeling request failed.',
            },
          })
          .catch(stop);
      }
    });
  };
  try {
    await remote.start();
    await local.start();
    await stopped;
  } finally {
    process.stdin.off('end', stop);
    try {
      await remote.terminateSession();
    } finally {
      await Promise.all([local.close(), remote.close()]);
    }
  }
}
