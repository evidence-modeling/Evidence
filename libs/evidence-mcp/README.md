# @evidence/mcp

[`src/modeling.ts`](src/modeling.ts) 将宿主绑定的 `ModelingPort` 暴露为进程内、stdio 或授权回环 HTTP 服务。桌面桥接不赋予客户端编辑权限。工具名和请求结构见[六工具契约](../evidence-protocol/src/modeling.ts)，旧工具名不再接受。

宿主负责授权、版本检查、持久化、审批与撤销。MCP 只转发已授权工具及其结构化回执，不公开内部业务算子，也不从工作区读取指南。

完整文档：[`apps/docs/libraries/evidence-mcp.md`](../../apps/docs/libraries/evidence-mcp.md) · [English](../../apps/docs/en/libraries/evidence-mcp.md)

```sh
pnpm nx run-many -t build,test,typecheck,lint -p evidence-mcp
```
