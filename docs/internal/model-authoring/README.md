# 建模架构与验收

EML、直接建模和注册算子是不同的**规划入口**，共用模型会话的候选执行内核。统一的是变更指令、草稿执行和可撤销的提交；各入口能表达的领域操作、授权、回执和落盘时机仍不同。

- 查 EML 能表达什么：[builtin → AuthoringCommand → 草稿执行](eml-commands.md)。
- 查手工入口的领域行为：[注册算子 → 计划指令 → EML 能力差异](operator-mutations.md)。
- 查包与宿主的职责：[Workspace layout](../../workspace-layout.md#modeling-entry-points)。

## 从输入到候选模型

```mermaid
flowchart TD
  EML["EML 解析与编译"] --> Plan["带基线和来源的变更计划"]
  Direct["类型化建模规划"] --> Plan
  Operator["注册算子输入校验与规划"] --> Plan
  Plan --> Session["模型会话核对基线"]
  Session --> Commands["executeChangePlan → executeCommands"]
  Commands --> Draft["executeDraft：隔离执行、校验、生成正逆补丁"]
  Draft --> Manual["手工编辑：提交会话后排队保存"]
  Draft --> Workbench["工作台：预检与决策，确认落盘后采纳"]
```

两种宿主从同一个候选执行内核取得结果，不共用落盘时序。

1. **规划。** [编译器](../../../libs/evidence-compiler/src/index.ts)解释 EML、校验证据引用并返回 `AuthoringPlan`、`needs_facts` 或 `invalid`。类型化调用者可用同一 [PlanBuilder](../../../libs/evidence-model-core/src/planning/index.ts)从模型快照规划，不必生成 EML。[注册表](../../../libs/evidence-model-session/src/operators/registry.ts)为每个算子选输入 Schema、规划函数和摘要，不接触可写草稿。`session.dispatch` 按当前基线规划并预检，`session.preparePlan` 接收已规划的变更。
2. **协议和权限。** [ChangePlan](../../../libs/evidence-model-core/src/changePlan.ts)携带 `base`（会话 revision 和模型摘要）、有序 `commands`、读写集、需要的决策及受影响流程。每条命令自带来源，故事步骤按稳定步骤 ID 关联来源，不按排序编号定位。EML 行列、画布动作、算子名和输入路径、CLI 命令都是诊断数据，不授予权限。`AuthoringPlan` 只含公开建模指令；`ChangePlan` 还可含图编辑、流程维护、审阅裁决和生长等宿主专用指令。后者要求 `contexts: 'all'` **且**执行宿主显式传 `allowHostCommands: true`；建上下文和追加经办授权还各有独立条件。
3. **预检和执行。** [会话](../../../libs/evidence-model-session/src/session/createModelSession.ts)核对基线，再由 [executeChangePlan](../../../libs/evidence-model-session/src/session/changePlan.ts)校验计划来源和 512 条指令上限，并调用 [executeCommands](../../../libs/evidence-model-session/src/execution/executeCommands.ts)。执行器在草稿中解析引用并复查权限，不靠计划声明的读写集放行。已有实体用 UUID 定位；计划内创建可按先前声明的业务键引用并绑定 UUID。宿主批量编辑也支持按业务键解析已有对象，并可在同批预留实体身份。
4. **候选和校验。** [executeDraft](../../../libs/evidence-model-session/src/execution/executeDraft.ts)隔离草稿，按指令维护派生查阅故事，比较已接受争议的证据是否改变，处理显式审阅裁决，再进行整模校验。失败丢弃整份候选，不保留有效前缀；预检成功返回文档、正逆补丁和实际影响，不改历史、不写磁盘。可携带来源的计划诊断与手工入口的类型化异常各自保留；真正发布还要核对会话版本。`applyPlan` 是内存提交接口，不是工作台持久化入口。

一个计划最多包含 512 条指令。一次建模操作可能展开成多条指令，例如金额字段和对应的币种规则。直接调用规划器时，若展开超限，应丢弃本次规划器并拆分操作；不能捕获错误后再用 `build()` 取出不完整的计划。故事与旅程共享 ID 空间，编辑既有流程时应沿用它的类型和 ID。

### 派生、审阅和删除的差异

- **查阅故事。** 有查阅投影维护器时，履约故事、领域故事或旅程的内容编辑先从草稿移走旧派生项，由投影器在重算时尽量保留身份；人工查阅故事保留。普通图或规则编辑刷新投影；只含显式 `rename_flow`、`delete_flows` 或 `describe_flow` 的计划按这些指令的结果保留查阅故事，不额外重算。EML 的整对象标题修改、显式 `Remove` 与同名手工操作不必采用相同策略。
- **查阅说明。** 重新生成查阅故事时，同一 ID 的说明会保留。若同批修改来源和说明，说明只应用到重算后仍存在的目标；目标 ID 消失时整批拒绝，需重新选择目标，不会把说明转给另一条查阅故事。
- **审阅。** EML 只登记待决的假设和待审的争议，由执行器分配 ID；可信手工入口可指定登记 ID 并显式裁决。已接受争议只有在举证时刻、来源或实际证明变化时才自动重开；改标题不改变证据。预览通过的 `rename_flow` 单独执行并迁移结构化证据引用，不把 ID 迁移当作新建或重开。显式裁决针对本批执行后的最终证据。
- **删除。** EML `Remove` 只删指定对象，不级联；如果因此留下不合法引用，候选不会发布。手工 `delete_stories` 可以分析或处理相关流程、孤立凭证及失去目标的审阅项；批量实体级联也由宿主专用指令处理，并保护不能随删的引用。不能只凭算子名或同名 builtin 判断效果相同。

## 入口与提交边界

| 入口               | 路径及权限                                                                                                                                                                                                                                                                                          | 事务与持久化                                                                                                             |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 桌面手工编辑       | [Renderer 投影](../../../apps/desktop/src/renderer/state/remoteProjection.ts)经 `model.apply` 发操作号、命令和预期版本；[工作区 RPC](../../../libs/evidence-runtime/src/rpc/handlers/workspace.ts)调用 `editor.edit`。`assumption.resolve` 固定为 `resolve_assumptions`。渲染端不持有工作区写权限。 | 一次有改动的算子对应一条 UI 事务；先更新内存和历史，再排队保存。                                                         |
| CLI 手工编辑       | [CLI `model apply` / `assumption resolve`](../../../apps/cli/src/commands/edit.ts)打开可写编辑器，逐步调用 `editor.edit`。                                                                                                                                                                          | JSON 数组是 1–1000 个**独立操作**，不是一份原子计划；可夹入撤销、重做、命名检查点及恢复。成功时 `flush` 后输出各步回执。 |
| 桌面工作台         | [会话界面](../../../apps/desktop/src/renderer/screens/editor/useModelingConversation.ts)经 [RPC `modeling.start`](../../../libs/evidence-runtime/src/rpc/handlers/modeling.ts)在活动编辑器上打开工作台。手工 EML 和内置 Pi 使用同一建模端口；只读编辑器不能启用 W。                                 | W 可申请写入；需审阅时只能由受信宿主 `modeling.decide` 决定。整份获准计划核实落盘后成为一次检查点，可整体撤销。          |
| 终端工作台 / Agent | [CLI `workbench`](../../../apps/cli/src/commands/workbench.ts)的 `preview`、`apply` 使用 W；`ask` 和 [`agent exec`](../../../apps/cli/src/commands/agent.ts)默认 R，显式 `--edit` 才用 W。                                                                                                          | `preview` 只预检；`apply` 请求发布。只有交互式、非 JSON 的可写终端绑定审批人。                                           |
| 独立 MCP           | [`mcp --stdio --workspace`](../../../libs/evidence-runtime/src/workspaceMcp.ts)在启动时绑定工作区，默认 R；显式 `--edit` 获取 W 和写租约。                                                                                                                                                          | W 可提交无需审批的计划；没有批准或撤销能力。                                                                             |
| 桌面外部 MCP       | [`--bridge`](../../../apps/desktop/src/main/workspaceWindows.ts)连接桌面宿主；[`modeling.external`](../../../libs/evidence-runtime/src/rpc/handlers/externalModeling.ts)绑定每个外部客户端的 R 权限。                                                                                               | 不可写、批准或撤销，不能继承桌面窗口自身的写权限。                                                                       |

[手工编辑器](../../../libs/evidence-runtime/src/editor.ts)在提交前检查写权限、并发版本和磁盘冲突。一旦候选引入同一角色同时允许和拒绝的查阅冲突（`API_READ_ROLE_CONFLICT`），不会进入历史或保存队列；[工作台预检](../../../libs/evidence-runtime/src/modeling/index.ts)也拦截这类新增冲突。算子业务回执不等于文档差异：例如 `grow_contract` 回执按输入合同分组给业务键，编辑器返回的 `createdIds` 来自实际差异。人工裁决和术语改名可同时留下随事务撤销的检查点。

工作台按[候选差异和受影响流程](../../../libs/evidence-runtime/src/modeling/changes.ts)复查授权范围，不能由调用方的写集绕过。普通写入直接保存；删除、批量覆盖、修改已确认口径及其依据、变更经办授权，或明确开启逐笔审批时，仍由可信宿主批准。待确认假设（包括高影响假设）和待审争议可以直接登记，不能由 EML 裁决。确认经办授权事实与批准具体变更是两次决策。切换讨论／编辑权限要创建新任务；旧任务不能继承新的写权限。

### 区分版本、回执和落盘

- **手工编辑先改内存。** 同一操作号、同一请求返回原回执，同号异请求拒绝。`revision` 是编辑器当前版本，`persistedRevision` 才是已保存的版本。保存失败不等于撤销内存修改。
- **一轮普通建模只产生一次保存。** 把关联修改提交为一个候选；在写入回执出现前，预检结果不代表已经落盘。[发布服务](../../../libs/evidence-runtime/src/modeling/workspace.ts)以 `sourceDigest` 防止覆盖磁盘源文件，写前复查授权与版本，写后重新读取模型，才在会话采纳并留下可撤回的 Checkpoint。显式预览、拒绝和无变化不发布。结果不明时用 `inspect` 的 `operation` 视图或 `workbench verify --operation <uuid>` 查原操作，不要重发为新操作。
- **三种校验对象不可互换。** 会话 revision/digest 绑定内存计划，工作区 revision/模型摘要绑定工作台请求，`sourceDigest` 保护磁盘源文件。审批期间可发生人工编辑，旧候选不能覆盖新基线。提交回执、对新保存模型的履约回放和目标系统 HTTP 验收是不同结果，后两者失败不回滚已核实的保存。

### 不从新指令规划的操作

- `story.syncReads` 采纳宿主投影校验后的查阅故事；仅实际变化入历史。`model.undo` / `model.redo` 切换会话快照；`checkpoint.create` 只捕获快照，`checkpoint.restore` 是可撤销的恢复。工作台宿主恢复还须核对授权、当前版本和检查点，走正式发布。
- [`prepareCommittedTransaction`](../../../libs/evidence-model-session/src/session/transactions.ts)核对调用方基线，通过 `session.dispatch` 生成已校验的事务，不接受调用方提供的裸补丁。`applyCommittedTransaction` / `applyCommittedTurn` 只回放已提交的外部事务补丁；`reloadDocument` 采纳外部快照并清空旧历史。这些不是 Pi 或 MCP 提交 EML 的入口。
- [工作区创建、草稿另存或复制](../../../libs/evidence-runtime/src/workspaces.ts)初始化独立目录；模型文件落盘和恢复由 [model-io](../../../libs/evidence-model-io/src/adapters/diskAdapter.ts)管理。履约回放、What-If 和 HTTP 验收消费模型，不发作者编辑指令。

## 验收入口

| 验收范围             | 回归用例                                                                                                                                                                                                                                                                              | 核对结果                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 统一执行与授权       | [changePlan](../../../libs/evidence-model-session/src/session/changePlan.spec.ts)、[graphCommands](../../../libs/evidence-model-session/src/session/graphCommands.spec.ts)、[administrativeCommands](../../../libs/evidence-model-session/src/session/administrativeCommands.spec.ts) | 同一计划能处理不同来源并撤销一次；越权、过期、超限或后半段失败不留前缀；直接宿主指令也执行领域约束。              |
| 跨入口的领域事实     | [modelingPlanning](../../../libs/evidence-runtime/src/modelingPlanning.spec.ts)、[modelingAuthoring](../../../libs/evidence-runtime/src/modelingAuthoring.spec.ts)、[modelingComposition](../../../libs/evidence-runtime/src/modelingComposition.spec.ts)                             | 比对合同、货币、截止时间及审阅状态；保留 ID、删除、批准与撤销粒度的差异；校验原步骤定位、前置实例与凭证角色绑定。 |
| 派生维护、补丁和身份 | [storyHistory](../../../libs/evidence-model-session/src/session/storyHistory.spec.ts)、[entityIdentity](../../../libs/evidence-model-session/src/session/entityIdentity.spec.ts)、[flowRename](../../../libs/evidence-runtime/src/flowRename.spec.ts)                                 | 只改描述、改名、删除与普通改动各有派生策略；预览过期拒绝，身份迁移、补丁回放及撤销后引用正确。                    |
| 并发、发布与外部权限 | [editor](../../../libs/evidence-runtime/src/editor.spec.ts)、[workbench](../../../libs/evidence-runtime/src/modeling/workbench.spec.ts)、[workspaceMcp](../../../libs/evidence-runtime/src/workspaceMcp.spec.ts)、[CLI edit](../../../apps/cli/tests/edit.spec.ts)                    | 拒绝新增查阅冲突；预览不落盘；批准、回执去重、授权撤销和保存中断按各宿主处理，外部 W 不等于审批。                 |

在仓库根目录可按改动范围运行，例如：

```bash
pnpm exec vitest run --config libs/evidence-model-session/vitest.config.mts src/session/changePlan.spec.ts
pnpm exec vitest run --config libs/evidence-runtime/vitest.config.mts src/modelingPlanning.spec.ts src/modelingAuthoring.spec.ts
pnpm exec vitest run --config apps/cli/vitest.config.mts tests/edit.spec.ts -t 'persists equivalent manual and offline EML edits'
```

跨端口验收见 [Workbench 评估工作流](../../../.github/workflows/agent-evals.yml)及其入口 `pnpm evals:workbench --local`。离线验收不需要模型网关，不等同于网关评估、发布批准或对目标 HTTP 服务的验收。
