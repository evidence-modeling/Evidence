---
title: evidence-mcp Modeling MCP Transport
description: Connect an authorized MCP client to the modeling runtime port.
docType: library
nxProjects:
  - evidence-mcp
  - evidence-protocol
covers:
  - libs/evidence-mcp/src/modeling.ts
  - libs/evidence-protocol/src/modeling.ts
---

# `evidence-mcp` Modeling MCP Transport

`@evidence/mcp/modeling` adapts the modeling runtime port to the standard MCP SDK. The workspace host binds the connection to a workspace and authorization grant; the server does not read or write the model directly. Built-in Pi calls the runtime port without MCP. External clients discover the tools allowed by their grant through `tools/list`.

## Connect an authorized client

Use the current loopback URL and bearer token from [client registration](../how-to/ai-and-mcp). Keep both in private configuration. The listener rejects nonmatching Host and browser Origin; do not make it public. The following example takes the current authorized endpoint and token as arguments, not from committed files:

```ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export async function readModelingState(endpoint: string, token: string) {
  const client = new Client({ name: 'model-reader', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    if (!tools.some((tool) => tool.name === 'get_state')) {
      throw new Error('The connection does not expose get_state');
    }
    return await client.callTool({ name: 'get_state', arguments: {} });
  } finally {
    try {
      if (transport.sessionId) await transport.terminateSession();
    } finally {
      await client.close();
    }
  }
}
```

## Host interfaces

- `createModelingMcpServer(port)` creates a server for an already authorized `ModelingPort`.
- `runModelingStdio(port)` serves the bound port over stdio. A desktop stdio client can use the authorized `evidence mcp --stdio --bridge` instead of creating a separate port.
- `startModelingHttp(port)` creates an authenticated loopback listener. Desktop supplies a factory that binds a port per successful initialization. Use the generated endpoint, not a hard-coded address. Subsequent requests carry `Mcp-Session-Id`; terminating the HTTP session releases that session's grant.

An MCP error and a business result are distinct. Read structured tool output and verify the original operation with `inspect` for any unknown write. Never replay it. See [MCP tools and boundaries](../reference/mcp-tools) for the available views and results.
