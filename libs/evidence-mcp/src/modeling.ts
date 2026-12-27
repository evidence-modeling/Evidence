import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  CancelledNotificationSchema,
  ErrorCode,
  ListToolsRequestSchema,
  type RequestId,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';

/** The host binds this port to a grant and owns modeling validation and authorization. */
export interface ModelingPort {
  listTools(): {
    name: string;
    description: string;
    inputSchema: object;
    outputSchema: object;
    annotations: { readOnlyHint: boolean };
  }[];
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
  port: ModelingPort,
  activeHttpCalls?: Map<RequestId, AbortController>,
): Server {
  const mcp = new Server(
    { name: 'evidence-modeling', version: '2.0.0' },
    { capabilities: { tools: {} } },
  );
  mcp.setRequestHandler(ListToolsRequestSchema, () => {
    try {
      // The port supplies MCP object schemas generated from its negotiated contract.
      return { tools: port.listTools() as Tool[] };
    } catch {
      throw internalError();
    }
  });
  mcp.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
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
  return createServerForPort(port);
}

/** One authorized port per stateless loopback listener; the bearer is required on every POST. */
export async function startModelingHttp(port: ModelingPort) {
  const token = randomBytes(32).toString('base64url');
  const tokenBytes = Buffer.from(token);
  const active = new Map<RequestId, AbortController>();
  let host = '';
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
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' }).end();
      return;
    }

    const transport = new StreamableHTTPServerTransport();
    const mcp = createServerForPort(port, active);
    // SSE lets the SDK settle a disconnected response even when a tool is still running.
    const closed = () => void mcp.close().catch(() => undefined);
    res.once('close', closed);
    void (async () => {
      try {
        await mcp.connect(transport);
        await transport.handleRequest(req, res);
      } catch {
        if (!res.headersSent) res.writeHead(500);
        if (!res.writableEnded) res.end();
      } finally {
        res.off('close', closed);
        await mcp.close();
      }
    })().catch(() => res.destroy());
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
  let closing: Promise<void> | undefined;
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
        for (const controller of active.values()) controller.abort();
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
