---
title: 模块二：模型构建、CEL 派生与静态门禁
description: 解析 layer:domain 核心引擎：DomainGraph、统一算子与 ModelSession 事务、原生 CEL 求值与 FmCheckReport 静态门禁。
docType: architecture
nxProjects:
  - evidence-model-core
  - evidence-fulfillment
  - evidence-model-session
  - evidence-language
  - evidence-compiler
  - evidence-runtime
  - evidence-cel
  - evidence-canvas-interaction
nxTargets:
  - evidence-model-core:test
  - evidence-fulfillment:test
  - evidence-model-session:test
  - evidence-language:test
  - evidence-compiler:test
  - evidence-runtime:test
  - evidence-cel:test
  - cli:build
covers:
  - libs/evidence-model-core/src/index.ts
  - libs/evidence-fulfillment/src/index.ts
  - libs/evidence-model-session/src/index.ts
  - libs/evidence-language/src/index.ts
  - libs/evidence-compiler/src/index.ts
  - libs/evidence-cel/src/index.ts
---

# 模块二：模型构建、CEL 派生与静态门禁

<script setup>
import { withBase } from 'vitepress'
</script>

本模块位于 `layer:domain`（`platform:universal`），承载核心图结构、渐进式变更算子、原生 CEL 求值、离线故事推演与投影，以及静态质量检查。

以下三个模型引擎同属 `layer:domain` 与 `platform:universal`。依赖方向为 **会话层 → 履约层 → 内核**，会话层也直接读取内核。三个包均通过 Vite 打包测试拒绝 Node 内置模块。

- [`evidence-model-core`](/libraries/evidence-model-core): 只读图谱、静态门禁、诊断和故事投影。
- [`evidence-fulfillment`](/libraries/evidence-fulfillment): 规范路由寻址、情景回放、What-If 推演和动态故事漂移。
- [`evidence-model-session`](/libraries/evidence-model-session): 类型化算子、补丁事务、编辑选区与撤销/重做。

---

## 1. 输入与输出边界

| 维度           | 说明                                                                                                                                            |
| :------------- | :---------------------------------------------------------------------------------------------------------------------------------------------- |
| **输入**       | `DomainModelDocument`、类型化算子命令或 RFC 6902 补丁、显式业务时标 `asOf` 与上下文作用域 `scopeRefs`。                                         |
| **输出**       | 惰性维护的 `DomainGraph`、包含正反补丁的 `ModelTransaction`、原生 CEL AST 与 `bigint` 安全求值结果、无 DOM 泳道布局几何、以及 `FmCheckReport`。 |
| **核心不变量** | 任何写操作不得破坏撤销历史与并发 revision；所有计算在内存中确定性完成，**不发送 HTTP 请求，也不读写系统时钟**。                                 |

---

## 2. 桌面编辑和外部工具共用建模事务

<div class="ev-diagram-card">
  <img :src="withBase('/diagrams/c4/static/zh/flow-desktop-mcp-write.png')" alt="桌面写入与外部 MCP 只读查询" loading="lazy" />
  <div class="ev-diagram-caption"><a :href="withBase('/diagrams/c4/zh/index.html#/view/flow-desktop-mcp-write/')" target="_self">在 LikeC4 中查看桌面写入与外部 MCP 读取</a></div>
  <div class="ev-diagram-caption">手工操作及 EML 编译后的变更由负责该工作区的运行时核对和保存，桌面授权桥接只读；独立 MCP stdio 通过 `--edit` 获得自己的写入租约。</div>
</div>

1. **直读材料与人工确认**
   - 建模 Agent 根据协议或蓝图起草故事，按幕组织叙述、操作和对其他故事的引用。缺失的事实须向用户核实；待确认的假设与已确认的事实分开记录。建模指南提供方法，不授予写入或审批权限。
2. **只读图谱与受控变更**
   - 内核的 `createDomainGraph` 构建实体索引、履约定义（`FulfillmentDefinition`）与关系拓扑；`evidence-model-session` 的私有变更函数在 Immer 草稿上执行原地变更并校验业务守卫（例如禁止自引用关系、禁止删除仍被派生规则引用的目标属性、`plays_role` 方向检验）。
3. **统一算子契约与 `ModelSession`（`evidence-model-session`）**
   - 桌面编辑器发送类型化编辑请求。Pi 和独立获授权的写客户端通过建模协议提交有界 EML。CLI 运行时核对版本，并用 `createModelSession` 执行算子、管理撤销和重做历史。
   - 各窗口独立维护选区，渲染已确认版本的只读投影。

### EML 编译与执行边界

EML（Evidence Modeling Language）表达一次编辑，不是第二份模型源文件。`@evidence/language` 只做解析，返回带源码范围的 AST 或诊断，不依赖领域模型。`@evidence/compiler` 结合只读快照解析引用，复用 `@evidence/model-core` 和 `@evidence/schema` 产出有序变更计划；编译失败只返回诊断，不改模型。两库都标记为 `type:lib`、`layer:domain`、`platform:universal`、`scope:model`。

`@evidence/model-core/change-plan` 定义变更计划。手工算子由 `dispatch` 规划，EML 和直接建模可通过 `@evidence/model-core/planning` 生成计划。`ModelSession` 核对基线和权限，在隔离草稿中执行整份计划，维护派生故事和审阅状态，再校验最终模型。任一步失败都不会提交部分结果。会话不依赖编译器。

EML 用 `Story` 建立故事，`Narrate`、`Create`、`Read`、`Update`、`Delete` 和 `Call` 写入各幕。编译器根据 `Create` 的目标对象区分资源和凭证。执行投影保留每次调用的身份；修订共享内容时编辑原故事，只改某次调用时用 `overrides`。详见[建模工具](../reference/mcp-tools)。

桌面编辑器可先采纳手工变更，再由队列异步保存。工作台预览不写盘，提交时由宿主核对实际影响和审批，在写租约内保存并核实结果后才采纳候选模型。Pi 直接调用运行时端口，`@evidence/mcp/modeling` 对外提供同一契约。外部工具不能自行授予权限或批准提案。

---

## 3. 原生 CEL 解析与瞬态样例 Oracle（`evidence-cel`）

- **词法作用域分析（`analyzeCelExpression`）**：基于 `@marcbachmann/cel-js` 解析原生 CEL AST，识别并排除内建常量与宏局部变量（如 `all` / `exists` 中的迭代变量），供属性血缘（`lineage`）和 Inspector 诊断使用。
- 故事样本、规则输入输出与 HTTP 请求和响应中的 `int`、`uint` 和 `money.minorUnits` 必须是 JSON 安全整数（−9,007,199,254,740,991 到 9,007,199,254,740,991），`uint` 不能为负。把原有的 `"42"` 改为 `42`；超出范围的编号请用字符串字段保存，不要转为数字。
- `date` 是实际存在的日历日期，例如 `"2024-02-29"`。`timestamp` 必须写明秒和时区，例如 `"2026-01-15T12:30:00+08:00"`。允许小数秒和小写 `t`、`z`。CEL 输出时间戳时仍转为 UTC，保留到秒。
- `duration` 使用 CEL 时长文本，例如 `"1h30m"` 或 `"1ns"`。推演保留纳秒精度。故事样本、规则和 HTTP 字段都拒绝 `"1 day"`、`"PT1H"` 等格式。
- **瞬态样例求值（`evaluateRuleOnExample`）**：要求显式传入 RFC 3339 `asOf` 时标与克隆后的类型化输入，不读环境时钟或外部文件；用于编译期预测派生字段结果，**不是后端业务模拟器**。

---

## 4. 静态门禁（`FmCheckReport`）与故事推演

`buildFmCheckReport`把**模型静态一致性**与**交付范围完整性**严格分开：

- `consistent`：无静态语法/引用/溯源错误，且校验期间 `currentDigest()` 未发生外部变动。
- `complete`：未指定 `--scope` 时明确为 `null`（不假装完整）；指定 `--scope <contextId>` 后通过 `selectScope` 隔离目标上下文及跨合同角色实现，检查所有字段来源、时标、主请求与确认闭环，无缺口且 `consistent` 方为 `true`。
- `testExampleCount` & `humanConfirmation`：明确标注为“声明的故事步骤数（非执行次数）”与 `"not-asserted-by-machine"`。
- **故事与 What-If**：内核通过 `resolveStoryTraces` 解析静态轨迹，供 `evidence-canvas-interaction` 计算泳道布局与高亮。`evidence-fulfillment` 的 `evaluateWhatIfTrigger` 在内存中求值违约假设，不访问网络。
- **投影与上下文**：`evidence-model-core` 的 `projectModelStories` 与 `projectStoryFacts` 将轨迹投影为 CLI 和桌面端共用的故事场景与单据卡片，`evidence-fulfillment` 的 `buildWhatIfFocusContext` 组装选定履约请求的推演上下文。它们不调用 Agent，也不生成旁白；`evidence-agent` 继续提供面向模型的旁白写作规范。

---

## 5. 最小验证命令

```sh
pnpm nx run-many -t test -p evidence-model-core,evidence-fulfillment,evidence-model-session
pnpm nx run-many -t test -p evidence-language,evidence-compiler
pnpm nx test evidence-cel

# 用已有模型运行静态门禁与离线故事推演
pnpm nx build cli
pnpm evidence check --workspace ./my-workspace --json
pnpm evidence story list --workspace ./my-workspace --json
pnpm evidence story verify --workspace ./my-workspace
```

> 参考关联：[三道独立关卡](/concepts/three-gates) · [锁定 CEL 派生与能力输出](/how-to/cel-derivation)
