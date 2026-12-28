---
title: MCP 工具清单与边界
description: 建模协议 v3 的六个工具、任务权限、提交回执和故障恢复。
docType: reference
nxProjects:
  - evidence-protocol
  - evidence-mcp
  - evidence-runtime
covers:
  - libs/evidence-protocol/src/modeling.ts
  - libs/evidence-protocol/src/modelingRequests.ts
  - libs/evidence-mcp/src/modeling.ts
  - libs/evidence-runtime/src/modeling/index.ts
---

# MCP 工具清单与边界

建模协议 v3 在内置 Pi 和外部 MCP 连接上使用同样的请求与结果契约。Pi 直接调用运行时，外部客户端用 MCP。标准 `initialize.protocolVersion` 是 MCP 传输版本，不是 Evidence 建模协议的 `3`。

自定义客户端在 `initialize` 中发送 `capabilities.experimental["evidence/modeling"] = { "version": 3 }`，并核对服务端返回同一能力。不能发送自定义能力的客户端可用桌面受管配置：HTTP 注册配置发送 `Evidence-Modeling-Version: 3`，随包 stdio 桥补齐缺少的版本信息；显式声明不兼容版本仍会失败。协商通过后再查 `tools/list` 和 `get_state`。HTTP 后续请求携带返回的 `Mcp-Session-Id`（含结束会话的 `DELETE`）及 Bearer 凭据。见[配置 AI 与 MCP](../how-to/ai-and-mcp)。

## 权限与工具

宿主绑定当前工作区、模型、调用方和权限。工具入参不能另传工作区路径、模型文档、权限或批准标志。`R`（仅讨论）只有四个工具；`W`（编辑模型）有六个；`A`（审阅任务）由可信宿主限定到已选审阅项及允许修改的对象、字段。调用时仍检查授权。`review` 在允许的模式下也只能查询。

| 工具         | 模式      | 请求与用途                                                                                                                                                                                                                                                   |
| ------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `get_state`  | R / W / A | 传 `{}`。获取当前 `base`、模型、模式、选区、目标、待决项摘要、指南版本。没有选区时 `selection` 为 `null`，请先查目录选目标。                                                                                                                                 |
| `read_guide` | R / W / A | 传 `{}` 打开内置指南索引，或传 `{"path": "…"}` 读取一个条目。指南不读取工作区文件。                                                                                                                                                                          |
| `inspect`    | R / W / A | 传 `view`。先用 `outline` 浏览或用 `search` 加 `query` 检索；`detail`、`sources`、`bindings`、`rule_scope`、`impact`、`report`、`openapi`、`implementation` 需传 `ref`。工程视图只读，不发布、不运行 HTTP 验收。`operation` 只用本调用方的操作引用查原回执。 |
| `execute`    | W / A     | 唯一写工具。传 `operationId`、`base`、`description`、`intent`，以及 EML `program` 或 `editId`、`editVersion`、`edits`。`preview` 只预检；`apply` 申请提交。                                                                                                  |
| `rehearse`   | R / W / A | 传 `ref`、`base` 和 `mode`。`replay` 用保存的示例，不传 `changes`；`what_if` 需传非空 `changes`，可改变示例输入、时间或暂时移除凭证，不改规则、不写回模型。                                                                                                  |
| `review`     | W / A     | `view: "pending"` 列待决项；`"impact"` 和 `"decision"` 另需 `ref`，查询影响或宿主已有裁决。批准或拒绝在可信宿主中完成，不是 MCP 工具。                                                                                                                       |

`base` 是当前的 `{revision, digest}`；使用返回的完整对象，不手填或只比版本号。`ref` 是当前授权范围内返回的 `{kind, id}`，不是标题、显示序号或文件路径。查询按需用 `fields`、`depth`（0–2）或 `limit`（默认 10，最多 30）缩小范围。返回 `nextCursor` 时，沿用相同查询并传回游标；模型或权限变化后应从头读。第一页没看到不代表不存在。

还可按需读取关系和接口候选：`relationships` 的 `ref` 指向上下文（查看其内部和可见的跨域关系），或指向实体（查看相连关系）。拥有完整模型权限时，`topology` 可接受模型或上下文引用，分页显示候选边界和跨域连接；`next_hops` 接受角色引用，不传 `routeId` 时先查入口，传入上次返回的 `routeId` 时查可达链接和动作。这些是模型投影，不是实际接口授权，也不执行 HTTP 验收。

## 按路径读取指南

先调用 `read_guide({})`（等同于 `{"path": "index"}`），从 `related` 里选择当前任务需要的条目。也可直接用已知路径，例如 `eml/language`、`methods/first-draft` 或 `diagnostics/repair`。例如，从索引打开 `methods/first-draft`，再沿链接查看可运行的 `patterns/repair-return` 示例。

成功结果的 `data` 包含 `version`、`path`、`title`、`kind`（`index`、`guide`、`example` 或 `diagnostic`）、`text`、可选的 `examples`（EML 程序字符串数组），以及 `related`（每项有 `path`、`title`、`when`）。一次只返回一个条目，不跨页或一次读多个主题；业务查询 `inspect` 的分页不变。路径未找到时返回 `status: "invalid_arguments"`、`reason: "guide.not_found"`，可用 `next.path` 重新打开索引。写入诊断如果带 `guide`，把它作为 `path` 读取对应说明。

## 示例：先查来源，再预检或演练

以下为 `tools/call` 中的 `name` 和 `arguments` 对象。先查目录并取得对象引用：

```json
{ "name": "get_state", "arguments": {} }
```

```json
{ "name": "inspect", "arguments": { "view": "outline", "depth": 1, "limit": 10 } }
```

对返回的故事或步骤引用调用 `inspect` 的 `sources` 或 `bindings`；只取回答所需字段。要核对保存的故事，使用同一版本 `base` 和返回的故事引用调用 `rehearse`（`mode: "replay"`）。查看 `passed`、通过的步骤范围和缺口，不把调用成功当成通过。

要写入，先用 `read_guide` 读取 `eml/language` 和需要的相关条目。例：在已授权的可写模型里预检新增参与方。下面的 `base` 是示例，请换成 `get_state` 返回的值。每次新的逻辑操作用新 UUID。

```json
{
  "name": "execute",
  "arguments": {
    "operationId": "66c6b177-f817-4211-a8c2-116fa0cc5a91",
    "base": { "revision": 12, "digest": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
    "description": "预检新增采购方",
    "intent": "preview",
    "program": "const d = Context(\"采购业务\", {kind: \"domain\"})\nParty(\"采购方\", {domain: d})"
  }
}
```

EML 是一次编辑的受限语言，不是 JavaScript，也不是模型数据文件。预检不会保存或批准；核对差异后，以新操作号发起 `apply`。不要把底层算子名或旧 JSON 载荷塞进 EML。

需要登记假设或争议时，从 `read_guide` 读取 `eml/review`，使用 `Assume` 或 `Dispute` 描述有业务依据的待审项。把记录写入模型不等于确认假设或接受争议结论；不能用 EML 设为已批准，也不能伪造来源值。

## 根据实际回执继续

| 状态                       | 下一步                                                                                                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `previewed`                | 查看未保存差异、影响、缺口和所需批准。                                                                                                                            |
| `invalid` / `needs_facts`  | 查看诊断位置或补充经核实的事实。用原工作稿的 `editId`、`editVersion` 与局部 `edits: [{find, replace}]` 修补；修补用新操作号。                                     |
| `needs_approval`           | 停止写入，等待可信宿主对这份提案裁决。聊天中的“同意”不是授权；外部客户端不能代批。                                                                                |
| `committed` / `unchanged`  | 前者返回新 `base`、检查点和检查，说明已保存；后者没有新版本。保存不等于回放或 HTTP 验收通过。                                                                     |
| `stale` / `denied`         | `stale` 要重新读取当前状态；`denied` 要停止，不得换工具绕过权限。                                                                                                 |
| `unknown` 或提交后连接中断 | 保留原操作号，不重发写入。用 `inspect` 的 `operation` 查询 `{ "kind": "operation", "id": "原操作 UUID" }`，在同一授权主体下查证。结果仍不明时不能断言成功或失败。 |

传输或参数失败不等于业务回执。对 MCP 错误、未支持的工具或不匹配的协议版本应停止并核对连接。工具返回的业务结果优先读取 `structuredContent`，不要从聊天文字推断提交结果。
