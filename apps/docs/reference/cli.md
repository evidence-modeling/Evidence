---
title: Evidence CLI 命令与参数
description: Evidence CLI 建模、推演、交付、HTTP 验收和本地 AI 服务命令参考。
docType: reference
nxProjects:
  - cli
nxTargets:
  - cli:build
  - cli:test
covers:
  - apps/cli/src/router.ts
  - apps/cli/src/commands/*.ts
---

# Evidence CLI 命令与参数

通过 [npm 安装 CLI](../guide/installation) 后，可运行 `evidence --help` 和 `evidence --version`。从 Evidence 源码根目录使用构建后的 CLI 时，将 `evidence` 换成 `pnpm evidence`，并显式传入 `--workspace`。

下文使用已安装的 CLI。在工作区根目录运行，或用 `--workspace` 指向包含 `.evidence/` 的目录。用 `evidence inspect --json` 查上下文 ID，用 `evidence story list --json` 查故事 ID。涉及采购或会员 ID 的命令使用[案例索引](../guide/examples)中的对应模型。

## 全局选项

- `--workspace <dir>`：指定包含 `.evidence/` 的业务工作区根目录；省略时从当前工作目录向上自动发现。
- `--help` / `help`：输出命令用法与可用选项。
- `--version`：按 `evidence/<版本号>` 格式打印当前安装的 CLI 版本。

> [!NOTE]
> 命令成功时返回 `0`，错误或门禁阻断时返回 `1`。`test` 和 `verify` 按验证策略决定能否继续，允许的零执行或 DoD pending 也可返回 `0`。验收结果以报告为准。

## 命令总览

| 命令                   | 参数概览                                                                                     | 用途                                                                  |
| ---------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `init`                 | `--name <name>`、`--no-github`                                                               | 在现有空目录初始化 `.evidence/` 工作区（若目录已初始化则报错）。      |
| `check`                | `--scope <id>`（可重复）、`--json`、`--strict`                                               | 内存中运行静态模型一致性与指定上下文责任范围检查。                    |
| `migrate`              | `--dry-run` 或 `--rollback`，可加 `--json`                                                   | [预览、迁移或回退故事源格式](#migrate)。                              |
| `story`                | `list`、`show <id>`、`verify [id]`；`--format markdown\|json\|text`、`--compact`、`--export` | [列出、查看或离线验证故事](#story)。                                  |
| `test`                 | 详见 [`test`](#test)                                                                         | 对运行中的服务执行已发布的验收计划。                                  |
| `verify <stage>`       | 详见 [`verify`](#verify)                                                                     | 运行正式验证并写出适用的报告。                                        |
| `export`               | 详见 [`export`](#export)                                                                     | 生成或逐字节校验发布契约、实现卡、验收计划及所选产物。                |
| `inspect-plan`         | `--flow <id>`（可重复）、`--summary`、`--input -`                                            | [展开已发布的验收计划](#inspect-plan)，输出 JSON。                    |
| `handoff`              | `<sliceKey> --out <新目录>`                                                                  | 从已发布的 Bruno 集合中[交接单项能力](../how-to/ai-coding-workflow)。 |
| `mock`                 | `--flow <id>`、`--port <number>`                                                             | 在回环地址上[回放已发布流程](#mock)。                                 |
| `render`               | 详见 [`render`](#render)                                                                     | 仅从发布 JSON 或指定阶段的报告 JSON 离线重建 Markdown。               |
| `context <capability>` | 详见 [`context`](#context)                                                                   | 从已保存的模型查询单项能力。                                          |
| `impact`               | `--baseline-workspace <dir>`                                                                 | 比较两个已保存模型的实现范围与复测范围。                              |
| `diff <base> <target>` | `--format markdown\|json`                                                                    | 用固定版本 `oasdiff` 比较两个工作区或 OpenAPI JSON 文件的接口兼容性。 |
| `compile`              | `--compact`                                                                                  | 校验并写出 `.evidence/derived/model.json` 编译快照。                  |
| `inspect`              | `--json` / `--digest`                                                                        | 打印模型名称与实体、关系、规则计数。                                  |
| `lineage`              | `--compact`                                                                                  | 写出 `.evidence/derived/lineage.json` 关键属性溯源图。                |
| `model apply`          | `--input <file>` `--if-digest <sha>` `--json`                                                | 提交单个算子或 JSON 批次并打印回执。                                  |
| `assumption resolve`   | `--input <file>` `--if-digest <sha>` `--json`                                                | 记录待确认假设的裁决。                                                |
| `story simulate`       | `<id> --step <ref>`，可选 `--trigger <id>`、`--json`                                         | 列出该步骤实例的可用假设或推演指定假设。                              |
| `agent`                | `exec --prompt <text>`，可选 `--edit`、`--flow`、`--step`、`--json`                          | 运行短任务，默认只读。                                                |
| `workbench`            | `ask`、`preview`、`apply`、`replay`、`what-if`、`verify`                                     | 从终端使用建模工作台。                                                |
| `mcp`                  | `--stdio`，另选 `--workspace <dir>`（可加 `--edit`、`--flow <id>`）或 `--bridge`             | 独立访问工作区，或只读连接已授权的桌面会话。                          |
| `app-server`           | `--stdio`                                                                                    | 通过本地管道提供与桌面配套的 JSON-RPC 服务。                          |

## 编辑已保存的项目

桌面自带 CLI，无需另装全局 CLI 或系统 Node。独立命令写入前请关闭该项目的编辑窗口。查询读取已保存的数据。若源文件摘要变化，请先核对当前模型，再决定是否重新应用修改。

`model apply` 的 JSON 算子和 `assumption resolve` 是人用命令，不属于 MCP 或内置助手权限。在已有项目的测试副本中，将以下内容保存为 `ops.json`。

```json
[{ "operator": "update_model_manifest", "input": { "name": "终端起草的采购订单" } }]
```

```sh
digest=$(evidence inspect --digest)
evidence model apply --input ops.json --if-digest "$digest" --json
evidence check
evidence story
evidence export
evidence export --verify --strict
```

用 `persistedRevision` 确认保存版本。批次内可用 `method` 指定 `model.undo`、`model.redo`、`checkpoint.create` 和 `checkpoint.restore`。检查点的 `name` 只在本批次有效。确认待决假设时，将 `{"resolutions":[{"id":"替换为实际编号","action":"confirm"}]}` 保存成文件，传给 `assumption resolve --input`。

## 建模短任务 {#modeling-workbench}

运行 `evidence agent exec --workspace . --prompt "哪张凭证证明平台实收？"`，或用相同参数运行 `evidence workbench ask`。默认只读；需写入时显式传 `--edit`。`evidence agent` 在交互终端逐条接收问题，不接续旧推理会话。用 `--flow <id>` 和可选的 `--step <ref>` 选定已保存的故事或步骤实例。模型服务可能计费。

将 `EVIDENCE_PI_AGENT_DIR` 设为 Pi 配置目录的绝对路径，将 `EVIDENCE_PI_HARNESS_CONFIG` 设为包含 `providerId`、`modelId` 的 JSON 对象，可加 `apiKey` 和 `thinkingLevel`。不要提交凭据。以下操作无需 Pi 凭据：

| 操作     | 命令与结果                                                                                                            |
| -------- | --------------------------------------------------------------------------------------------------------------------- |
| 预检 EML | `evidence workbench preview --workspace . --input change.eml`，检查工作稿，不保存。                                   |
| 提交 EML | `evidence workbench apply --workspace . --input change.eml`，申请提交。高影响提案须在真实交互终端核对并裁决。         |
| 正式回放 | `evidence workbench replay --workspace . --flow <id>`，运行保存的示例，可用 `--step <ref>` 回放到指定步骤实例（含）。 |
| 假设推演 | `evidence workbench what-if --workspace . --flow <id> --omit <ref>`，临时排除选区内的凭证签发步骤实例，不写回模型。   |
| 查证入模 | `evidence workbench verify --workspace . --operation <uuid>`，查原操作回执。结果不明时不重发写入。                    |

提交含 `Represent` 但缺少经办依据的草稿时，交互终端（不加 `--json`）先显示三方身份与上下文，并询问是否确认经办授权事实。仅在业务原件支持时答 `y`；然后才单独询问是否批准本次修改。第一次确认不保存；否认或拒绝后重新提交，要重新确认。

任务操作加 `--json` 输出版本化 JSON Lines，从 `task.finished` 读取状态、`saved` 和 `verified`；预检完成不代表已保存或回放通过。JSON 模式不做交互批准。`workbench verify` 输出原回执查询结果而非进度流。这些结果不代替交付验收。外部连接见[配置 AI 与 MCP](../how-to/ai-and-mcp)。

若 `task.blocked` 的 `code` 为 `context_overflow`，请缩小选区或减少本次材料；若为 `output_truncated`，请拆分请求。先看 `task.finished.saved` 和已有提交回执，再决定如何继续，勿重发结果不明的写入。

## App-server 协议

`app-server` 是桌面端与随包 CLI 的配套通道，不是公开 MCP 端点。它使用 Content-Length 帧的 JSON-RPC。握手要求协议 6.0 和匹配的 `buildId`，请使用当前桌面发行包内的 CLI。仅协议版本相同还不够。

---

## `check`

```sh
evidence check --scope "$CONTEXT_ID"
```

- `--scope <id>`：可重复传入多个 Context UUID，限定必须满足完整责任闭环的业务上下文范围。
- `--json`：输出机器可读的 JSON 报告，包含 `modelDigest`、规则校验、阻断/警告详情及 `pendingAssumptions`。
- `--strict`：额外要求整个工作区没有待确认的业务假设，不受 `--scope` 限制。默认只提示，不因假设待确认而失败。

---

## `migrate`

先关闭工作区的其他写入程序，保留独立备份。在工作区根预览，检查 `files`、`stories`、`rules`、`cases`、`references` 和 `issues`。与维护者核对无误后再执行第二行。

```sh
evidence migrate --dry-run --json
evidence migrate
evidence check
evidence export --verify
```

`deliveryImpact` 在同一份当前交付配置下，对照旧源和转换后的候选模型。逐项查看 OpenAPI 动词与路径、请求和响应及共享 Schema、授权矩阵、正负 HTTP 验收步骤、Bruno 文件和实际观测到的规则结果。每项列出前后数量、摘要及新增、移除、变化的标识。出现差异或投影失败会在写备份前阻断。零条结果不代表规则已执行；这也不代替原版本发布物复验或真实 HTTP 验收。

`--dry-run` 不写文件。`preview` 表示可迁移，`current` 表示已是当前格式。`migrated` 表示模型已切换到 `storyFormat: 2`，并已重新生成交付物。`blocked` 退出 `1`，请按报告修复，不要手改格式标记。

`evidence migrate --rollback` 按原备份回退模型，成功返回 `rolled_back`。不能与 `--dry-run` 合用，也不会恢复旧版交付物。适用范围、备份路径和回退条件见[工作区迁移](./workspace-layout#迁移已有工作区)。

---

## `story`

先列出故事，把返回的完整 `id` 赋给 `STORY_ID`。用 `--flow <id>` 可以代替位置参数，不能同时传两者。`list` 不接受 ID。

```sh
evidence story list --json
evidence story show "$STORY_ID" --format json --compact
evidence story verify "$STORY_ID" --json
evidence story verify --json
```

- 不带参数的 `evidence story` 列出全部原故事，不单列执行时生成的步骤组。`show` 按 ID 精确查找。`--format` 支持 `markdown`（默认）、`text` 和 `json`。`--json` 输出 JSON，配合 `--compact` 可压成一行。
- JSON 报告是数组，即使只选一个故事。`scenes[].steps[]` 保留编写的内容和引用。`replay.steps[]` 展开实际调用；检查 `replay.passed`、`results`、`gaps`，另看 `readiness`。成功打印报告不等于验证通过。
- `verify` 仅做离线回放，不发 HTTP 请求。省略 ID 时验证全部故事。选集为空或任一回放未通过时退出 `1`；纯叙述草稿的 `replay.status` 为 `narrative_only`，不算通过。
- `story --export` 按格式写入 `.evidence/stories/story.md`、`story.txt` 或 `story.json`，仅导出当前报告。发布请用 `evidence export`：故事目录中的受管产物只有 `story.md` 和 `stories.json`，后者是含 `stories` 数组的对象。

### `story simulate`

从上述故事的 `replay.steps[].ref` 原样复制目标实例引用到 `STEP_REF`。不要用显示序号或复用步骤的局部 ID 替代。先查该步的 `triggers`，把其中一个 ID 赋给 `TRIGGER_ID` 后再执行第二行，读取 `evaluation`。

```sh
evidence story simulate "$STORY_ID" --step "$STEP_REF" --json
evidence story simulate "$STORY_ID" --step "$STEP_REF" --trigger "$TRIGGER_ID" --json
```

若签发步骤提供 `missing_evidence`，选择它可查看缺少该凭证的影响。推演不写回模型，也不发送 HTTP 请求。运行已发布的验收计划请用 [`test`](#test)。

---

### 查询与接口下线

在 `evidence story show <id> --json` 的 `replay.steps[].bindings[]` 中，按 `operationId`、`method` 和 `path` 定位接口，按 `use` 核对该次操作的角色、范围和来源。`pointer` 指向 OpenAPI 中的操作。相同路径可能有多条使用依据；不要只取第一条或合并权限。没有绑定不表示可以自行推断路由。

在故事步骤的 `operation` 中显式写 `action: "read"`，用 `cardinality: "one"` 读取单项或 `"many"` 列举集合。创建操作不会补写集合查询。参见[查询步骤](./dsl-schema#两类系统故事的查阅步骤)。

若导出遇到 `API_CONTRACT_STORY_REMOVED`，先在工作区运行 `evidence diff --review-removals`，逐项核对方法和路径。执行 `evidence export --confirm-removal <digest>` 可确认本次下线。需要过渡期时，用 `evidence export --deprecate-removed <ISO日期>` 保留标记为废弃的操作及 `Deprecation`、`Sunset` 响应头，HAL 不再提供对应动作。

## `context`

从已保存的模型只读查询，导出前也可使用。位置参数默认是操作 ID 或切片键。使用 `--flow <id>` 时，位置参数是该流程中的调用实例 ID；使用 `--obligation` 时，位置参数是完整义务 ID。每次查询使用一种定位方式，输出为 JSON。

```sh
evidence context signContractCommodityOrder --audience frontend
evidence context 'order-from-quotation#sign' --flow order-from-quotation --audience testing
```

默认的 `full` 视角返回完整卡片及关联任务。`frontend` 提供前端对接任务、字段责任、当前角色可读取的结果和后续操作，`backend` 提供服务端任务、核算和 HTTP 义务，`testing` 提供调用实例、HTTP 义务及业务缺口。`selection` 与 `verificationDigest` 在各视角保持一致。用 `omitted` 查省略项，按 `full` 续查。`uncompiled` 保留未编译步骤和原因。打开项目时可从桌面交付中心查阅对应视图；MCP 的 `inspect` 在授权范围内提供只读 `implementation` 视图。离线交接从 `.evidence/INDEX.md` 进入 `tasks.md`，当前操作资格以客户端收到的 HAL 关系为准。

## `impact`

在订单演进仓库根目录运行。[订单契约演进 README](https://github.com/evidence-modeling/example-order-evolution#readme)

```sh
evidence impact --workspace ./v2 --baseline-workspace ./v1
```

从两个工作区的模型和设置在内存中重建清单，不读取已导出的卡片，也不写文件或发送 HTTP 请求。JSON 中的 `direct` 列出新增、删除和业务变化，`dependents` 列出依赖方，`verificationChanged` 列出验证输入变化，`affectedTaskIds` 定位受影响的任务，`regressionCandidates` 补齐复测所需的前置能力。`byteChanged` 和 `assetBytesChanged` 比较重建的产物。用 `export --verify` 检查实际磁盘文件。省略基线或模型身份不一致时返回 `unknown` 并以 `1` 退出。

## `export`

CLI 从 [工作区设置](workspace-layout.md#共享设置) 读取交付与验收默认值。已保存配置可直接用 `evidence export --verify` 校验。显式参数优先，`init --no-github` 会写入 `delivery.githubWorkflows: false`。

```sh
evidence export
evidence export --verify
```

| 参数                                         | 作用                                                                                                 |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `--verify`                                   | 只读校验模式：在内存中重新投影并与已提交交付物逐字节比对，有缺失、差异或工作流过期时退出码为 `1`。   |
| `--strict`                                   | 与 `--verify` 一起使用，另要求所有业务假设已确认；有待确认项时列出编号、影响与所属故事并退出 `1`。   |
| `--openapi` / `--tests`                      | 分别选择发布或验收范围，默认同时导出。                                                               |
| `--docs`                                     | 随发布契约生成离线 Scalar 文档及本地资源。                                                           |
| `--bruno`                                    | 随验收计划生成 Bruno 请求集合、映射与交接说明。                                                      |
| `--all`                                      | 同时启用 `--docs` 和 `--bruno`，不改变 `delivery.development` 的选择。                               |
| `--agents-md` / `--no-agents-md`             | 启用或跳过同步与校验根目录 Agent 文件中的 Evidence 区块（默认启用）。                                |
| `--github` / `--no-github` / `--github-only` | 启用或跳过受管工作流。`--github-only` 仅生成或校验工作流。                                           |
| `--watch`                                    | 持续自动同步OpenAPI 与所选验收产物，使用工作区设置；不可与其他导出范围、配置覆盖或 `--verify` 组合。 |

默认导出包括自包含 OpenAPI、故事报告、能力卡、实现任务、紧凑 HTTP 验收计划和三个受管 GitHub Actions 工作流。`--openapi` 只选发布范围（契约和故事报告），可加 `--docs`。`--tests` 只选实现和验收范围（含 `delivery/implementation/` 下的 `plan.json`、`tasks.md`、`interactions.md` 和 `acceptance/` 下的计划），可加 `--bruno`。不指定范围时同时导出两者。运行 `evidence test` 无需 Scalar 或 Bruno。

三个附加选项都不写回配置。一次性导出时，核验要带上相同选项，例如 `evidence export --all` 后运行 `evidence export --all --verify`。不能将这些选项与 `--watch`、`--github-only` 或不匹配的单一范围组合。需要桌面、监听和 CI 保持一致时，在[工作区设置](./workspace-layout)中启用 `delivery.docs` 或 `delivery.bruno`。导出、监听和静态核验只处理本地文件。入口为 `.evidence/INDEX.md`。

导出会在需要时创建 `AGENTS.md`，仅当 `CLAUDE.md` 已存在时同步其中的区块。`--verify` 只比较这两个文件中的受管区块；`--no-agents-md` 不影响对 `.evidence/INDEX.md` 的校验。

---

完整导出还会刷新[选中的开发产物](./workspace-layout#可选开发产物)。`--openapi` 随契约更新选中的类型，`--tests` 不更新类型。两种部分导出都不重建 Mock 场景。输入发生变化时旧场景失效，完整导出后才能再次使用。`--github-only` 不改动开发产物。

## `inspect-plan`

```sh
evidence inspect-plan --workspace . --flow direct-order | jq '.data.flows[].steps[].occurrenceId'
```

在采购模型工作区运行上例。命令读取已发布的紧凑计划，向标准输出写入 JSON，`data.flows[].steps` 已按执行顺序展开，包含共享前置，`data.obligations` 列出对应检查。重复 `--flow` 可选多条流程，省略则查看全部。`--input -` 从标准输入读取计划。只看流程、步骤和检查数量时，用 `evidence inspect-plan --summary`（`flows`、`steps`、`obligations`）。此视图不写回工作区，也不发 HTTP 请求。不要用输出覆盖计划。参见[按流程和调用实例读取计划](../libraries/evidence-acceptance)。

## `mock`

```sh
evidence mock --flow direct-order --port 4010
```

先在 `delivery.development.mock` 中选择 `http` 并完整导出。`--flow` 必填。服务监听 `127.0.0.1`，默认端口 `4010`，用 `--port 0` 自动选择空闲端口，按 `Ctrl+C` 停止。启动时核验清单与已发布的契约、计划和场景。文件缺失或过期时重新运行 `evidence export`。若流程不支持回放，在 `mock/scenarios.json` 的 `data.unsupported` 中查看涉及的步骤和原因。

只用合成数据，不发送真实凭据、令牌或 Cookie。HTTP 必须带 `X-Evidence-Session`，取值为 1–128 个 ASCII 字母、数字、`.`、`_` 或 `-`。MSW 默认使用工厂指定的会话。`X-Evidence-Role` 填当前步骤的 `roleRef`，匿名步骤省略。`X-Evidence-Actor` 选择身份槽，默认 `primary`。同一会话内，每个场景幂等键绑定不同的非空值，场景重复该键时复用绑定值。重置时携带会话头发送 `POST /__evidence/reset`。

步骤含 `initial` 时，在同一会话先发送 `initial.request`，紧接着发送 `request`，以便回放条件读取或幂等重试。

回放采用步骤记录的身份和时钟，匹配当前步骤的方法、路径、查询、必要请求头和结构化请求体。目标 API 的未匹配请求在本地失败，不推进状态，也不转发到后端。只有已声明的拒绝场景会返回业务错误。参见 [HTTP 和 MSW 演示](../guide/examples#采购签约与场景回放)。

## `render`

```sh
evidence render --workspace <dir>
evidence render --workspace <dir> --report <stage>
```

`<dir>` 指包含 `.evidence/` 的目录。若要在空目录重建，按原相对路径放入同一次导出的 `.evidence/markdown.json` 及其所列的全部 JSON 输入。清单记录导出范围和输入摘要。完整导出、`--tests` 和 `--openapi` 各自提供所需输入，无需从其他版本补文件。

默认重建本次发布范围内的 Markdown，包括工作区索引与受管导航区块。`story.md` 根据 `.evidence/stories/stories.json` 的 `stories` 数组重建，任务与调用说明取自计划、能力卡和共享契约。选择 Bruno 后，交接说明取自 HTTP 计划和映射。版本、语言和配置相同时，重建结果与导出逐字节一致。若缺少输入、摘要不符或引用跨越不同发布来源，先按报错路径恢复同次导出的文件。检查通过后才写入受管内容，保留区块外的文字。

`--report` 只重建指定报告。用已有报告文件名去掉扩展名作为阶段，例如 `evidence render --workspace . --report dod` 从 `.evidence/reports/dod.json` 生成 `dod.md`。输入是该次运行已脱敏的报告，重建不会发起新请求或产生新的验收结论。

两种模式都不读取或修改源模型，也不执行 CEL。业务规则变化后先用 `export` 重新发布。要核对发布物与保存的模型是否一致，请用 `export --verify`。

---

## `test`

限定范围或空选择仍可能触发不带凭据的 `HEAD` 探测。`test`、`verify acceptance` 或 `verify contract-fuzz` 检出 `X-Evidence-Mock: 1` 时报告目标无效，以非零状态退出，保留已有报告。

验收只发起 HTTP 请求，不需要安装 Playwright 浏览器。

CLI 在首次请求前[核对完整输入](../how-to/ci-gates)。`--allow-drift` 只放宽响应漂移检查。只执行过 `export --tests` 且发布目录为空或不存在时，报告记为 `manifest` 清单校验。残缺的发布目录会导致校验失败。

JSON 报告的 `input` 包含 `current`、可选的 `baseline`、实际执行侧 `executedSide` 和选择摘要 `selectionDigest`。每一侧分别记录模型、配置和验收计划的 SHA-256 摘要。`published` 模式另含契约摘要。旧报告缺少 `input` 表示未记录身份。允许空选择时执行了零条流程，报告保留原因，`passed` 为 `false`。

```sh
TEST_URL=http://127.0.0.1:8080
evidence test --target "$TEST_URL" --verbose
```

| 参数                                     | 作用                                                                                                        |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `--target <url>`                         | 待验收的后端服务基址（省略时回退读取工作区配置中的 `acceptance.targetHost`）。                              |
| `--auth-profiles <json-or-file>`         | 按主体槽位提供角色凭据（优先使用本地 JSON 文件路径或环境变量 `EVIDENCE_ACCEPTANCE_AUTH_PROFILES`）。        |
| `--as-of <utc>`                          | 覆盖发送请求时附带的业务时钟头（`x-evidence-asof`），已编译断言仍取自故事；仅受信任测试服务应消费该请求头。 |
| `--timeout <ms>`                         | 单次 HTTP 请求超时毫秒数，由 `acceptance.timeoutMs` 提供默认值（内置 `5000`）。                             |
| `--concurrency <n>`                      | 并发执行的故事流数量，由 `acceptance.concurrency` 提供默认值（内置 `4`）。每条流内的步骤按顺序执行。        |
| `--filter <pattern>`                     | 按流程名子串或 glob 筛选整条故事（会包含分支前的所有前置步骤）。                                            |
| `--tag <label>`                          | 可重复传入多个标签过滤，要求故事同时匹配全部标签。                                                          |
| `--tier <tier>`                          | 可重复传入验收层级过滤（`smoke`、`happy`、`rule_counterexample`、`derived_negative`）。                     |
| `--rule <rule>`                          | 可重复传入派生拒绝规则过滤（如 `input.forbidden_field`、`state.deadline_expired`）。                        |
| `--bail` / `--no-bail`                   | 覆盖清单中的阶段失败中断策略（决定当前阶段失败后是否跳过后续阶段）。                                        |
| `--gate <gate>`                          | 指定 `regression` 或 `dod` 门禁。                                                                           |
| `--baseline-workspace <dir>`             | 指定基线工作区供 `regression` / `dod` 对比流程指纹；未传基线时按同名标签筛选。                              |
| `--scope <id>`                           | 仅对指定业务上下文运行验收。                                                                                |
| `--stub-map <json-or-file>`              | 将依赖业务上下文 ID 映射到 HTTP stub URL，支持 JSON 或文件路径。                                            |
| `--allow-drift` / `--no-allow-drift`     | 报告响应体 Schema 漂移但不使门禁失败。                                                                      |
| `--allow-pending` / `--no-allow-pending` | 仅限 `dod` 门禁：容许未完成的符合条件断言保留 `pending` 状态，但执行报错或严格漂移仍会失败。                |
| `--verbose` / `--json`                   | 输出每步请求/断言失败明细，或输出结构化 JSON 报告。                                                         |
| `--report <format>`                      | 标准输出报告格式：`markdown` 或 `junit`（与 `--json` 互斥）。                                               |
| `--write-reports`                        | 同时将 JSON、Markdown 与 JUnit XML 写入 `.evidence/reports/`。                                              |

---

## `verify`

```sh
evidence verify contract --workspace "$MODEL_DIR" --baseline-workspace "$BASE_DIR" --require-baseline
evidence verify acceptance --workspace "$MODEL_DIR" --target "$TEST_URL"
evidence verify contract-fuzz --workspace "$MODEL_DIR" --target "$TEST_URL"
```

- `contract` 运行严格模型检查、受管产物核验，并在提供有效基线时运行原生 `oasdiff`。`--require-baseline` 要求已发布基线。`--agents-md` 或 `--no-agents-md` 可沿用导出时的 Agent 区块选项。
- `acceptance` 要求显式 `--target`，支持 `test` 的用例选择、基线、凭据和执行选项。`--baseline-workspace` 需和 `--gate dod` 或 `--gate regression` 一起使用。CLI 负责适用的冒烟和派生阶段前置。使用 `test --verbose` 可查看本地执行的详细终端诊断。
- `contract-fuzz` 要求显式 `--target`、已发布的自包含 OpenAPI 和 `PATH` 中的 Schemathesis 4.35.0 `st`。支持 `--mode negative|all`（默认 `negative`）、`--max-examples <n>`（默认每操作 25 个）和 `--seed <n>`。认证从 `EVIDENCE_FUZZ_AUTH_HEADER` 读取完整的 Authorization 头。

取得验证结果后，默认写出 `.evidence/reports/<stage>.json` 和 `.md`，适用时还写 `.xml`（JUnit）与 `.sarif`（可定位的静态发现）。验收门禁用 `dod` 或 `regression` 作报告文件名。`--write-reports` 仍可传入。终端默认输出可读详情，`--json` 和 `--report <markdown|junit|sarif>` 互斥。所有格式使用同一报告结论。在 `validation.data` 下检查 `conclusion`、`coverage.executed` 和 `disposition.allowContinue`，区分实际通过、允许的零执行、DoD pending 与阻断结果。详见 [CI 门禁](../how-to/ci-gates)。

---

## `diff`

```sh
evidence diff ./baseline-workspace ./target-workspace --format markdown
```

已发布的 CLI 和源码仓库均使用 `@oasdiff/oasdiff` 自动安装的原生程序。可通过 `EVIDENCE_OASDIFF_BIN` 指定与 CLI 要求版本一致的可执行文件。

- 接受两个位置参数 `<base> <target>`，可以是业务工作区目录或两个 OpenAPI JSON 文件路径。
- `--format json|markdown`：输出结构化增量或 Markdown 兼容性摘要（默认 `markdown`）。
- 存在正式发布时读取工作区的 `openapi.json`，否则比较模型投影。旧拆分基线应先在独立工作区用原版本模型重建。
