---
title: evidence-model-session 模型会话库
description: 类型化模型算子、原子事务、不可变编辑状态、撤销重做与选区。
docType: library
nxProjects:
  - evidence-model-session
nxTargets:
  - evidence-model-session:build
  - evidence-model-session:test
  - evidence-model-session:typecheck
  - evidence-model-session:lint
covers:
  - libs/evidence-model-session/src/index.ts
  - libs/evidence-model-session/src/operators/registry.ts
  - libs/evidence-model-session/src/session/transactions.ts
---

# `evidence-model-session` 模型会话库

本页面向类型化编程接口和手工编辑。下面的算子名称不是 MCP 工具，不能交给 Pi 调用。Agent 的入口见[建模工具](../reference/mcp-tools)。

`@evidence/model-session` 负责模型编辑。它使用 [`evidence-model-core`](/libraries/evidence-model-core) 的只读图谱，并在实体键变更时，通过 [`evidence-fulfillment`](/libraries/evidence-fulfillment) 的规范寻址同步故事路径参数。它不读写文件，也不调用 IPC。

- **本地编辑：** `createModelSession` 管理当前文档、惰性图谱、选区与撤销/重做历史。通过 `session.dispatch` 提交类型化 `OperatorCommand`，不要调用私有变更函数。
- **桌面编辑**由 CLI 运行时执行。渲染端通过 `@evidence/model-session/view` 读取投影，基于已确认的版本提交意图。版本过期时，先获取新快照再决定是否重试。
- **选区：** `describeSelectionContext`、`selectedEntityDetails` 与 `selectionOperators` 将有序选区适配成图谱事实和类型化命令。纯图谱查询仍由内核提供。

```ts
import { createModelSession } from '@evidence/model-session';
import { createEmptyDomainModel } from '@evidence/schema';

const session = createModelSession({ document: createEmptyDomainModel() });
session.dispatch({
  operator: 'upsert_stories',
  input: {
    storySources: {
      upsert: [
        {
          type: 'story',
          id: 'story.outing',
          title: '安排出行',
          provenance: 'simulation',
          inputs: {},
          scenes: [
            {
              id: 'plan',
              title: '商定日期',
              steps: [{ kind: 'narrative', id: 'talk', text: '两人约好周五出发。' }],
            },
          ],
        },
      ],
    },
  },
});
session.undo();
```

领域、合同与履约分别使用 `grow_domain`、`grow_contract`、`grow_fulfillment`。用 `trace_evidence` 围绕现有凭证补齐上游数据和派生。通用编辑使用 `upsert_entities`、`delete_entities`、`upsert_relationships`、`delete_relationships`、`upsert_stories`、`delete_stories`、`mutate_rules`、`update_model_manifest`。对支持改名的流程，先预览影响，再用 `rename_flow` 原子提交。审阅与变化点使用 `record_assumptions`、`resolve_assumptions`、`upsert_dispute_playbacks`、`spawn_variation_story`、`roleify_and_invert_dependency`。`review_dispute`、`rename_ubiquitous_term` 由工作台执行。

在下游凭证或领域 `thing` 的 `tracesTo` 中填写上游 `targetRef`，可附 `label` 和适用的 `cardinality`。在当事方角色的 `playedBy` 中填写域内参与方，在上下文角色上填写另一上下文的合同，在凭证角色上填写跨上下文时点凭证或本地上下文角色。底层关系算子用于精确修边。`trace_evidence` 以 `anchorEvidenceRef` 定位现有凭证，原子提交支撑凭证、边界角色、引用、派生规则和字段来源。派生规则由目标字段触发，结果类型默认沿用目标字段类型。

编辑实体或关系时，实体引用接受业务键或 UUID。一个批次生成一个包含正向和逆向补丁的事务。单条实体或关系编辑使用只包含一项的数组。

`upsert_stories` 的 `storySources.upsert` 按 ID 保存完整的 `type: "story"` 对象，不合并局部字段。故事里的实体引用用 UUID。删除用 `storySources.remove: [{ type: "story", id: "story.outing" }]`。同一批次可以同时更新被引用故事和调用方，每个 ID 只提交一次。共享修改写入被引用的原故事，仅对当前调用生效的变更写入引用步骤的 `overrides`。不能编辑派生步骤组。跨故事格式迁移后，请重新打开会话，不要重用旧事务或撤销记录。

服务和测试也使用 `session.dispatch(command)`。返回值中，`document` 是当前快照，`result` 是算子的业务回执，`transaction` 保存实际变更的对象 ID 和正反补丁。没有变更时 `transaction` 为 `null`，不会新增撤销记录。不要用 `result.createdIds` 推断整批变更的影响范围。

已有 `ChangePlan` 时，用 `session.preparePlan(plan, scope)` 预检。只有 `prepared` 结果可发布。预检不会改变当前模型或撤销历史；发布前若基线已变化，须基于新快照重新规划。授权由宿主提供，与指令来源无关。

```sh
pnpm nx run-many -t build,typecheck,lint,test -p evidence-model-session
```

另见 [模型构建、CEL 与静态门禁](/architecture/model-and-derivation) 中的桌面与 MCP 写入流程。
