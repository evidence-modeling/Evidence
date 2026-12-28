import { request } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { expect, it } from 'vitest';
import {
  createModelingMcpServer,
  ModelingMcpRequestError,
  MODELING_MCP_CAPABILITIES,
  MODELING_MCP_VERSION_HEADER,
  runModelingBridgeStdio,
  startModelingHttp,
  type ModelingPort,
} from './modeling.js';

const tool = {
  name: 'get_state',
  description: 'Read the bound modeling state.',
  inputSchema: { type: 'object', additionalProperties: false },
  outputSchema: { type: 'object', required: ['status'] },
  annotations: { readOnlyHint: true },
};
const state = { status: 'ok', base: { revision: 4, digest: 'fixture' } };
const port: ModelingPort = {
  listTools: () => [tool],
  async call(name, args) {
    if (name === 'get_state') {
      if (Object.keys(args as object).length) {
        throw new ModelingMcpRequestError('invalid_arguments', [
          { path: ['path'] },
        ]);
      }
      return state;
    }
    if (name === 'execute') return { status: 'denied', committed: false };
    if (name === 'inspect') throw new Error('private workspace path');
    throw new ModelingMcpRequestError('unknown_tool');
  },
};

it.each(
  ['in-memory', 'HTTP', 'stdio'].flatMap((kind) => [
    { kind, version: 1 },
    { kind, version: 2 },
    { kind, version: 3 },
  ]),
)(
  'uses only modeling v3 over $kind (requested $version)',
  async ({ kind, version }) => {
    const client = new Client(
      { name: 'modeling-test', version: '1.0.0' },
      {
        capabilities: { experimental: { 'evidence/modeling': { version } } },
      },
    );
    const connect = async (transport: Parameters<Client['connect']>[0]) => {
      if (version === 3) await client.connect(transport);
      else
        await expect(client.connect(transport)).rejects.toMatchObject({
          code: ErrorCode.InvalidParams,
          data: {
            code: 'unsupported_modeling_version',
            supportedVersions: [3],
          },
        });
    };
    let closeHost: (() => Promise<void>) | undefined;
    try {
      if (kind === 'in-memory') {
        const mcp = createModelingMcpServer(port);
        closeHost = () => mcp.close();
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        await mcp.connect(serverSide);
        await connect(clientSide);
      } else if (kind === 'HTTP') {
        const { endpoint, token, close } = await startModelingHttp(port);
        closeHost = close;
        await connect(
          new StreamableHTTPClientTransport(new URL(endpoint), {
            requestInit: { headers: { Authorization: `Bearer ${token}` } },
          }),
        );
      } else {
        await connect(
          new StdioClientTransport({
            command: process.execPath,
            cwd: import.meta.dirname,
            args: [
              '--conditions=@evidence/source',
              '--input-type=module',
              '-e',
              `import { runModelingStdio, ModelingMcpRequestError } from '@evidence/mcp/modeling';
              await runModelingStdio({
                listTools: () => [${JSON.stringify(tool)}],
                async call(name, args) {
                  if (name === 'get_state') {
                    if (Object.keys(args).length) throw new ModelingMcpRequestError('invalid_arguments', [{ path: ['path'] }]);
                    return ${JSON.stringify(state)};
                  }
                  if (name === 'execute') return { status: 'denied', committed: false };
                  if (name === 'inspect') throw new Error('private workspace path');
                  throw new ModelingMcpRequestError('unknown_tool');
                }
              });`,
            ],
            stderr: 'pipe',
          }),
        );
      }

      if (version !== 3) return;
      expect(client.getServerCapabilities()).toMatchObject(
        MODELING_MCP_CAPABILITIES,
      );
      await expect(client.listTools()).resolves.toEqual({ tools: [tool] });
      await expect(client.callTool({ name: 'get_state' })).resolves.toEqual({
        structuredContent: state,
        content: [{ type: 'text', text: JSON.stringify(state) }],
      });
      await expect(client.callTool({ name: 'execute' })).resolves.toMatchObject(
        {
          structuredContent: { status: 'denied', committed: false },
        },
      );
      await expect(
        client.callTool({ name: 'get_state', arguments: { path: '/foreign' } }),
      ).rejects.toMatchObject({
        code: ErrorCode.InvalidParams,
        data: { code: 'invalid_arguments', issues: [{ path: ['path'] }] },
      });
      await expect(client.callTool({ name: 'old_tool' })).rejects.toMatchObject(
        {
          code: ErrorCode.InvalidParams,
          data: { code: 'unknown_tool' },
        },
      );
      await expect(client.callTool({ name: 'inspect' })).rejects.toMatchObject({
        code: ErrorCode.InternalError,
        message: 'MCP error -32603: Modeling request failed.',
        data: undefined,
      });
    } finally {
      await client.close();
      await closeHost?.();
    }
  },
);

it.each([
  { header: undefined, capability: undefined },
  { header: '2', capability: 3 },
  { header: '3', capability: 2 },
  { header: '3, 3', capability: 3 },
])(
  'rejects missing or inconsistent HTTP version declarations: $header / $capability',
  async ({ header, capability }) => {
    const listener = await startModelingHttp(port);
    const client = new Client(
      { name: 'modeling-http-test', version: '1.0.0' },
      capability === undefined
        ? {}
        : {
            capabilities: {
              experimental: { 'evidence/modeling': { version: capability } },
            },
          },
    );
    try {
      await expect(
        client.connect(
          new StreamableHTTPClientTransport(new URL(listener.endpoint), {
            requestInit: {
              headers: {
                Authorization: `Bearer ${listener.token}`,
                ...(header === undefined
                  ? {}
                  : { [MODELING_MCP_VERSION_HEADER]: header }),
              },
            },
          }),
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.InvalidParams,
        data: { code: 'unsupported_modeling_version', supportedVersions: [3] },
      });
    } finally {
      await client.close();
      await listener.close();
    }
  },
);

it('rejects unauthenticated calls, foreign origins and mismatched hosts before dispatch', async () => {
  const listener = await startModelingHttp(port);
  const { endpoint, token } = listener;
  const auth = { authorization: `Bearer ${token}` };
  const body = JSON.stringify({
    jsonrpc: '2.0',
    method: 'tools/call',
    id: 1,
    params: { name: 'get_state' },
  });
  const post = async (headers: Record<string, string>) => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        ...headers,
      },
      body,
    });
    await response.body?.cancel();
    return response.status;
  };
  try {
    expect(new URL(endpoint).hostname).toBe('127.0.0.1');
    await expect(post({})).resolves.toBe(401);
    await expect(post(auth)).resolves.toBe(400);
    await expect(
      post({ authorization: `Bearer ${'X'.repeat(43)}` }),
    ).resolves.toBe(401);
    await expect(post({ ...auth, origin: 'http://localhost' })).resolves.toBe(
      403,
    );
    const hostStatus = Promise.withResolvers<number | undefined>();
    const foreignHost = request(
      endpoint,
      { method: 'POST', headers: { ...auth, host: 'foreign.example' } },
      (res) => {
        res.resume();
        hostStatus.resolve(res.statusCode);
      },
    );
    foreignHost.on('error', hostStatus.reject);
    foreignHost.end();
    await expect(hostStatus.promise).resolves.toBe(403);
  } finally {
    await listener.close();
  }
});

it.each([undefined, 2, 3])(
  'forwards a stdio bridge client without rewriting an explicit version: %s',
  async (version) => {
    const listener = await startModelingHttp(port);
    const client = new Client(
      { name: 'modeling-bridge-test', version: '1.0.0' },
      version === undefined
        ? {}
        : {
            capabilities: {
              experimental: { 'evidence/modeling': { version } },
            },
          },
    );
    try {
      const connecting = client.connect(
        new StdioClientTransport({
          command: process.execPath,
          cwd: import.meta.dirname,
          args: [
            '--conditions=@evidence/source',
            '--input-type=module',
            '-e',
            `import { runModelingBridgeStdio } from '@evidence/mcp/modeling';
          await runModelingBridgeStdio({
            endpoint: ${JSON.stringify(listener.endpoint)},
            token: ${JSON.stringify(listener.token)},
          });`,
          ],
          stderr: 'pipe',
        }),
      );
      if (version === 2) {
        await expect(connecting).rejects.toMatchObject({
          data: {
            code: 'unsupported_modeling_version',
            supportedVersions: [3],
          },
        });
        return;
      }
      await connecting;
      await expect(client.listTools()).resolves.toEqual({ tools: [tool] });
      await expect(client.callTool({ name: 'get_state' })).resolves.toEqual({
        structuredContent: state,
        content: [{ type: 'text', text: JSON.stringify(state) }],
      });
    } finally {
      await client.close();
      await listener.close();
    }
  },
);

it('rejects a bridge endpoint that is not the modeling loopback path', async () => {
  await expect(
    runModelingBridgeStdio({
      endpoint: 'http://127.0.0.1:1234/mcp',
      token: 'a'.repeat(43),
    }),
  ).rejects.toThrow('Expected an Evidence modeling MCP loopback URL.');
});

it.each(['cancel', 'disconnect', 'shutdown'] as const)(
  'aborts an active port call on HTTP %s',
  async (action) => {
    const started = Promise.withResolvers<void>();
    const stopped = Promise.withResolvers<void>();
    const work = Promise.withResolvers<unknown>();
    const listener = await startModelingHttp({
      ...port,
      async call(...[_name, _args, signal]: Parameters<ModelingPort['call']>) {
        signal!.addEventListener('abort', () => stopped.resolve(), {
          once: true,
        });
        started.resolve();
        return work.promise;
      },
    });
    const client = new Client({ name: 'modeling-test', version: '1.0.0' });
    const cancel = new AbortController();
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(listener.endpoint), {
          requestInit: {
            headers: {
              Authorization: `Bearer ${listener.token}`,
              [MODELING_MCP_VERSION_HEADER]: '3',
            },
          },
        }),
      );
      const outcome = client
        .callTool({ name: 'get_state' }, undefined, { signal: cancel.signal })
        .then(
          () => 'completed',
          () => 'interrupted',
        );
      await started.promise;
      if (action === 'cancel') cancel.abort();
      if (action === 'disconnect') await client.close();
      if (action === 'shutdown') await listener.close();
      await stopped.promise;
      await expect(outcome).resolves.toBe('interrupted');
    } finally {
      work.resolve(state);
      await client.close();
      await listener.close();
    }
  },
);
