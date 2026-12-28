import { EventEmitter } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import type { WebContents } from 'electron';
import {
  MODELING_MCP_CAPABILITIES,
  MODELING_MCP_VERSION_HEADER,
  ModelingMcpRequestError,
  type ModelingPort,
  type ModelingToolDefinition,
} from '@evidence/mcp/modeling';
import { expect, it, vi } from 'vitest';
import { startMcpBridgeRuntime } from './bridgeRuntime.js';

const tool: ModelingToolDefinition = {
  name: 'get_state',
  description: 'Read the bound modeling state.',
  inputSchema: { type: 'object', additionalProperties: false },
  outputSchema: { type: 'object', required: ['status'] },
  annotations: { readOnlyHint: true },
};
const sender = () => {
  const events = new EventEmitter();
  let destroyed = false;
  return {
    contents: Object.assign(events, {
      isDestroyed: () => destroyed,
    }) as unknown as WebContents,
    destroy() {
      destroyed = true;
      events.emit('destroyed');
    },
  };
};
const fakePort = (call: ModelingPort['call']) => ({
  listTools: () => [tool],
  call: vi.fn(call),
  close: vi.fn(),
});
const state = (model: string) => ({ status: 'ok', model });
const connect = async (endpoint: string, token: string) => {
  const client = new Client({ name: 'MCP client', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
        [MODELING_MCP_VERSION_HEADER]: '3',
      },
    },
  });
  await client.connect(transport);
  return { client, transport };
};

it('keeps the first editor through focus changes and rejects its closed grant and session id', async () => {
  const first = sender();
  const second = sender();
  let selected = first.contents;
  const firstPort = fakePort(async (name, args) => {
    if (name !== 'get_state') throw new ModelingMcpRequestError('unknown_tool');
    if (Object.keys(args as object).length)
      throw new ModelingMcpRequestError('invalid_arguments', [
        { path: ['path'] },
      ]);
    return state('first');
  });
  const secondPort = fakePort(async () => state('second'));
  const bindModeling = vi.fn((target: WebContents) =>
    target === first.contents ? firstPort : secondPort,
  );
  const runtime = await startMcpBridgeRuntime({
    selectSender: () => selected,
    bindModeling,
    publishStatus: vi.fn(),
  });
  const { client, transport } = await connect(runtime.endpoint, runtime.token);
  const sessionId = transport.sessionId!;
  try {
    expect(client.getServerCapabilities()).toMatchObject(
      MODELING_MCP_CAPABILITIES,
    );
    expect(await client.listTools()).toEqual({ tools: [tool] });
    await expect(
      client.callTool({ name: 'get_domain_model' }),
    ).rejects.toMatchObject({
      code: ErrorCode.InvalidParams,
      data: { code: 'unknown_tool' },
    });
    await expect(
      client.callTool({ name: 'get_state', arguments: { path: '/foreign' } }),
    ).rejects.toMatchObject({
      code: ErrorCode.InvalidParams,
      data: { code: 'invalid_arguments', issues: [{ path: ['path'] }] },
    });
    selected = second.contents;
    await expect(client.callTool({ name: 'get_state' })).resolves.toMatchObject(
      { structuredContent: state('first') },
    );
    expect(bindModeling).toHaveBeenCalledExactlyOnceWith(first.contents);
    expect(secondPort.call).not.toHaveBeenCalled();

    first.destroy();
    await expect(client.listTools()).rejects.toMatchObject({
      code: ErrorCode.InternalError,
    });
    await expect(client.callTool({ name: 'get_state' })).rejects.toMatchObject({
      code: ErrorCode.InternalError,
    });
    expect(firstPort.close).toHaveBeenCalledOnce();
    expect(bindModeling).toHaveBeenCalledTimes(1);
    await transport.terminateSession();
    const reply = await fetch(runtime.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${runtime.token}`,
        'Mcp-Session-Id': sessionId,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(reply.status).toBe(404);

    const reconnected = await connect(runtime.endpoint, runtime.token);
    try {
      await expect(
        reconnected.client.callTool({ name: 'get_state' }),
      ).resolves.toMatchObject({ structuredContent: state('second') });
      expect(bindModeling).toHaveBeenLastCalledWith(second.contents);
    } finally {
      await reconnected.client.close();
    }
    expect(JSON.stringify(runtime.status())).not.toContain(runtime.token);
  } finally {
    await client.close();
    await runtime.dispose();
  }
  expect(secondPort.close).toHaveBeenCalledOnce();
  expect(runtime.status().listening).toBe(false);
});

it('rejects unauthorized and old-version clients before binding an editor', async () => {
  const selectSender = vi.fn(() => sender().contents);
  const runtime = await startMcpBridgeRuntime({
    selectSender,
    bindModeling: () => fakePort(async () => state('unused')),
    publishStatus: vi.fn(),
  });
  try {
    const headerCases: Record<string, string>[] = [
      {},
      {
        Authorization: `Bearer ${runtime.token}`,
        [MODELING_MCP_VERSION_HEADER]: '2',
      },
    ];
    for (const headers of headerCases) {
      const client = new Client({ name: 'client', version: '1' });
      const transport = new StreamableHTTPClientTransport(
        new URL(runtime.endpoint),
        { requestInit: { headers } },
      );
      try {
        await expect(client.connect(transport)).rejects.toMatchObject(
          headers.Authorization
            ? {
                data: {
                  code: 'unsupported_modeling_version',
                  supportedVersions: [3],
                },
              }
            : { code: 401 },
        );
      } finally {
        await client.close();
      }
    }
    expect(selectSender).not.toHaveBeenCalled();
  } finally {
    await runtime.dispose();
  }
});
