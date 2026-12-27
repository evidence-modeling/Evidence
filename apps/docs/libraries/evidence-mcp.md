---
title: evidence-mcp 建模 MCP 传输库
description: 将获授权的 MCP 客户端连接到建模 v2 端口。
docType: library
nxProjects:
  - evidence-mcp
  - evidence-protocol
covers:
  - libs/evidence-mcp/src/modeling.ts
  - libs/evidence-protocol/src/modeling.ts
---

# `evidence-mcp` 建模 MCP 传输库

`@evidence/mcp/modeling` 把建模 v2 端口接入标准 MCP SDK。工作区宿主绑定身份、版本与权限；MCP 服务不直接读写模型。内置 Pi 直接调用运行时端口，不经过 MCP。外部客户端只看到六工具契约中本次授权的工具。

## 接入授权客户端

从[注册客户端](../how-to/ai-and-mcp)取得本次回环 URL 与 Bearer 令牌，保存在私有配置中。服务拒绝不匹配的 Host 与浏览器 Origin，请勿公开暴露。下面的例子使用当前已授权的地址与令牌作为参数，不从仓库读取凭据：

```ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export async function readModelingState(endpoint: string, token: string) {
  const client = new Client({ name: 'model-reader', version: '1.0.0' }, { capabilities: { experimental: { 'evidence/modeling': { version: 2 } } } });
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  try {
    await client.connect(transport);
    const capability = client.getServerCapabilities()?.experimental?.['evidence/modeling'];
    if (capability?.version !== 2) {
      throw new Error('Evidence modeling v2 is required');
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

## 宿主接口

- `createModelingMcpServer(port)` 给已授权的 `ModelingPort` 创建 MCP 服务。
- `runModelingStdio(port)` 经 stdio 提供绑定端口。连接桌面的 stdio 客户端可以使用授权的 `evidence mcp --stdio --bridge`，而不是另建端口。
- `startModelingHttp(port)` 创建获授权的回环监听器；桌面提供工厂，在每次成功初始化时绑定一份会话端口。使用返回的端点，不写死地址。后续请求携带 `Mcp-Session-Id`；结束 HTTP 会话时释放该会话授权。

MCP 错误与业务结果不同。读取结构化结果；写入未知时用 `inspect` 查原操作，不能重发。视图与结果见[MCP 工具清单与边界](../reference/mcp-tools)。
