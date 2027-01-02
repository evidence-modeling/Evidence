---
title: MCP 工具清单与边界
description: 六个建模工具、任务权限、提交回执和故障恢复。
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

内置 Pi 和外部 MCP 客户端使用同一套建模工具 Schema。Pi 直接调用运行时，外部客户端用 MCP。`initialize.protocolVersion` 是标准 MCP 传输版本，`serverInfo` 标识服务端软件。

按标准 MCP 流程初始化连接即可，无需 Evidence 专用能力声明或版本请求头。用 `tools/list` 查看本次连接可用的工具及输入 Schema，再调用 `get_state`。HTTP 后续请求（含结束会话的 `DELETE`）继续携带 Bearer 凭据和返回的 `Mcp-Session-Id`。见[配置 AI 与 MCP](../how-to/ai-and-mcp)。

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

客户端不应依赖 `get_state.data.budget`。是否需要补充事实、修订或批准，以当前操作回执为准。

## 按路径读取指南

先调用 `read_guide({})`（等同于 `{"path": "index"}`），从 `related` 里选择当前任务需要的条目。也可直接用已知路径，例如 `eml/language`、`methods/first-draft` 或 `diagnostics/repair`。从索引打开 `methods/first-draft`，再沿链接查看可运行的 `patterns/repair-return` 示例。返回的 `version` 标识内置指南内容。

成功结果的 `data` 包含 `version`、`path`、`title`、`kind`（`index`、`guide`、`example` 或 `diagnostic`）、`text`、可选的 `examples`（EML 程序字符串数组），以及 `related`（每项有 `path`、`title`、`when`）。一次只返回一个条目，不跨页或一次读多个主题；业务查询 `inspect` 的分页不变。路径未找到时返回 `status: "invalid_arguments"`、`reason: "guide.not_found"`，可用 `next.path` 重新打开索引。写入诊断如果带 `guide`，把它作为 `path` 读取对应说明。

## 示例：先查来源，再预检或演练

以下为 `tools/call` 中的 `name` 和 `arguments` 对象。先查目录并取得对象引用：

```json
{ "name": "get_state", "arguments": {} }
```

```json
{ "name": "inspect", "arguments": { "view": "outline", "depth": 1, "limit": 10 } }
```

故事引用的 `kind` 一律为 `"story"`，包括配置了 `composition` 的故事。对返回的故事或步骤引用调用 `inspect` 的 `sources` 或 `bindings`；只取回答所需字段。要核对保存的故事，使用同一版本 `base` 和返回的故事引用调用 `rehearse`（`mode: "replay"`）。查看 `passed`、通过的步骤范围和缺口，不把调用成功当成通过。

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

编写故事先读 `read_guide({"path":"eml/scenes"})`。用 `Story` 开始，`Narrate` 保留叙述，`Call` 引用另一故事。`Create` 根据对象类型创建资源或凭证，`Read` 用 `cardinality: "one"`（默认）或 `"many"`，`Update` 用 `mode: "partial"`（默认）或 `"full"`，`Delete` 删除资源。凭证不能更新或删除。EML 可以省略默认值，[故事 JSON](./dsl-schema) 中的 `operation` 要显式保存这些参数。

例如以下 `program` 只记录原话，可以预览或保存，但没有可验证的操作：

```text
const story = Story("讨论出行安排", {provenance:"simulation"})
Narrate(story, {id:"talk", text:"两人商量了出行日期，尚未决定是否参加。"})
```

为同一幕连续填写相同的 `sectionId` 和 `title`。续编先用 `inspect` 读取当前故事和步骤 ID，用 `FindStory`、`Step` 定位，修改已有操作用 `ChangeStep`。`Call` 的 `bindings` 绑定输入，`Use` 用于前置或委托装配。不要把工具返回的 `ref`、源步骤 ID 或回放中的调用实例引用互相替换。

编写或修订派生和守卫时，查看 `read_guide({"path":"eml/rules"})`。用 `If(条件, 成立值, 不成立值)` 表达已确认的不同口径：条件是布尔值，两个分支须同型，结果须与派生字段或守卫同型。引号内的内容是文本，不是公式。保存修订后，分别回放原例和新例；不要用演练的独立预期倒推规则。

需要登记假设或争议时，从 `read_guide` 读取 `eml/review`，使用 `Assume` 或 `Dispute` 描述有业务依据的待审项。把记录写入模型不等于确认假设或接受争议结论；不能用 EML 设为已批准，也不能伪造来源值。

`inspect` 的 `sources` 结果中，`valueType` 可选。类型为 `timestamp` 时可按原时区展示时间；查证时仍使用原始 `value`。不要仅凭字符串形状把编号当作时间。

来源带 `declaration` 时，`declaration.title` 标识模型中的对象，`declaration.rule` 指向声明该值的规则。按返回的对象引用和字段追溯，不按金额合并来源。即使标价和模拟付款相同，也不能据此证明有人付过款。查阅多页来源时，先读完相关页再判断有没有对应的声明。

## 根据实际回执继续

| 状态                       | 下一步                                                                                                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `previewed`                | 查看未保存差异、影响、缺口和所需批准。                                                                                                                            |
| `invalid` / `needs_facts`  | 查看诊断位置或补充经核实的事实。用原工作稿的 `editId`、`editVersion` 与局部 `edits: [{find, replace}]` 修补；修补用新操作号。                                     |
| `needs_approval`           | 停止写入，等待可信宿主对这份提案裁决。聊天中的“同意”不是授权；外部客户端不能代批。                                                                                |
| `committed` / `unchanged`  | 前者返回新 `base`、检查点和检查，说明已保存；后者没有新版本。保存不等于回放或 HTTP 验收通过。                                                                     |
| `stale` / `denied`         | `stale` 要重新读取当前状态；`denied` 要停止，不得换工具绕过权限。                                                                                                 |
| `unknown` 或提交后连接中断 | 保留原操作号，不重发写入。用 `inspect` 的 `operation` 查询 `{ "kind": "operation", "id": "原操作 UUID" }`，在同一授权主体下查证。结果仍不明时不能断言成功或失败。 |

`committed` 回执可包含 `storyChanges`。`stories` 统计本次新增、修改或删除的原故事，`operations` 统计变更的操作步骤（含查询）。叙述、引用、重复调用和派生投影不另计为操作。这些数值不是项目总数或验收通过数。重开工作区或授权受限时，回执可能不带这组统计；不要按零处理，也不要从 `changes` 中推算。严格校验回执的客户端需同步更新字段。

传输或参数失败不等于业务回执。连接失败时核对 MCP 初始化和凭据；工具不可用时核对 `tools/list` 和连接权限。优先从 `structuredContent` 读取业务结果，不从聊天文字推断是否提交。
