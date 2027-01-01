---
title: 模块一：Schema 契约与工作区 IO
description: 解析 layer:schema (evidence-schema) 与 layer:io (evidence-model-io) 的分层架构、工作区安全边界与原子持久化。
docType: architecture
nxProjects:
  - evidence-schema
  - evidence-model-io
nxTargets:
  - evidence-schema:test
  - evidence-model-io:test
  - cli:build
covers:
  - libs/evidence-schema/src/index.ts
  - libs/evidence-model-io/src/index.ts
---

# 模块一：Schema 契约与工作区 IO

本模块在 `layer:schema` 定义模型源的语法契约，在 `layer:io` 读写 `.evidence/` 工作区。加载后的 `DomainModelDocument` 在 `stories` 中保留分幕原稿。执行索引按需派生，不写入文档。

- **源码位置**：[`libs/evidence-schema`](https://github.com/evidence-modeling/Evidence/tree/main/libs/evidence-schema)、[`libs/evidence-model-io`](https://github.com/evidence-modeling/Evidence/tree/main/libs/evidence-model-io)
- **运行时边界**：`evidence-schema` 为 `platform:universal`（零 Node/DOM 依赖，浏览器与 Node 共用）；`evidence-model-io` 为 `platform:node`，独占磁盘 I/O 与路径防越界守卫。

---

## 1. 输入与输出边界

| 维度       | 说明                                                                                                                                             |
| :--------- | :----------------------------------------------------------------------------------------------------------------------------------------------- |
| **输入**   | 工作区 `.evidence/model/` 中的清单、实体、关系、规则、[故事源](../reference/workspace-layout)等文件，以及 `.evidence/config.json`。              |
| **输出**   | 经过 Zod 语法与跨对象语义校验的 `DomainModelDocument`（`ruleLanguage: "CEL"`）、路径级诊断列表、以及排序后 bytes 计算得到的 `SHA-256` 模型摘要。 |
| **不变量** | 底层 Schema 层绝对不反向依赖域计算、API 投影或验收执行（`onlyDependOnLibsWithTags: []`）；所有受管路径禁止通过符号链接逃逸工作区根目录。         |

---

## 2. Schema 分层架构（`evidence-schema`）

`@evidence/schema` 提供原语和模型语法。`@evidence/model-core` 负责领域查询和图语义校验。

1. **L0 原语层（`primitives/`）**
   - 标识与正则契约：`DomainIdSchema`、`AttributeNameSchema`、`CEL_VARIABLE_PATTERN`。
   - `VALUE_TYPE_NAMES` 列出 FM 值类型。故事样本和 HTTP 字段共用 `@evidence/schema` 的 `JSON_VALUE_SCHEMAS`，CEL 也用它校验日期、时间戳和时长。
   - `prettyCanonicalJson` 和 `compactCanonicalJson` 提供规范化序列化。JSON Patch 请求由 `@evidence/model-session/contracts` 的 `JsonPatchSchema`（RFC 6902）校验。
2. **L1 模型、故事与审阅（`model/`、`story/`、`review/`）**
   - `DomainModelManifestSchema`：校验模型标识、名称、`ruleLanguage: "CEL"`、`entryContextRefs` 和必填的 `storyFormat: 2`。
   - `model/` 中的 `EntityASTSchema`、`RelationshipASTSchema` 和 `RuleASTSchema` 分别定义实体、关系和规则。
   - `story/` 中的 [`StorySchema`](../reference/dsl-schema) 定义单条故事，`StoryCatalogSchema` 校验故事数组。故事源包含场景、叙述、操作和引用。业务编排、领域操作、履约和查阅索引是执行投影，不是并列的源文件。
   - `review/` 中的 `AssumptionSchema` 和 `DisputePlaybackSchema` 分别定义业务假设和争议回放。它们引用故事或步骤，不是故事步骤。
3. **领域查询与两段校验（`@evidence/model-core`）**
   - 操作结构由 `@evidence/schema` 的 `OperationStepSchema` 校验。判断是否为导航式读取、提取预期拒绝状态码时，从 `@evidence/model-core` 导入 `isStoryNavigationRead`、`expectedStoryRejectionStatus`。
   - `@evidence/schema` 的 `DomainModelDocumentSyntaxSchema` 先完成结构合法性（`.strict()` 拒绝未知字段）；
   - `strictValidateDomainModel` 再执行跨对象语义校验（例如引用目标是否存在、`timeRole` 属性是否满足 `timestamp + required + keyData`、`source` 与 `derivedByRuleRef` 互斥、跨分支 `forkedFrom` 是否合法），产出稳定的诊断错误码供工具与 UI 消费。

---

## 3. 工作区发现与原子持久化（`evidence-model-io`）

磁盘适应层由 `evidence-model-io` 与 `evidence-model-core/adapters` 协同完成：

1. **工作区发现与安全边界**
   - `workspacePaths(root)` 解析 `.evidence/`、`model/`、`delivery/`与 `config.json`。
   - CLI 默认从当前目录向上查找最近的 `.evidence` 目录，**不跨越 Git 仓库边界**；同时对读取与写入路径校验 `realpath` / `lstat`，阻止符号链接逃逸。
2. **确定性解析与摘要**
   - 编辑器、文件监听和交付使用同一组模型源文件，包括 `.evidence/model/model.json` 和各受管源目录中的 JSON 文件。`README.md`、隐藏文件和目录、`generated/` 与 `__pycache__/` 不计入模型摘要，保存时也不会清理这些文件。
   - `modelDigestOf` 按相对路径排序后逐文件计算 `path -> sha256(bytes)` 再汇总为整体 `SHA-256`，因此移动整个仓库目录不会改变摘要，而任何单字节变动都能被主进程与 API 加载器感知。
3. **幂等与原子写回**
   - `writeModelDirectory` 对比待写内容与磁盘现有字节：**字节完全一致的文件直接跳过**，变更的文件通过同目录临时文件 + `rename` 原子替换，不再属于文档的受管 JSON 文件从源树清理。
   - 支持传入 `expectedFiles` 做乐观并发冲突检测，防止桌面端覆盖外部编辑器或 `git checkout` 的新修改。

---

## 4. 最小验证命令

```sh
# 1. 运行 Schema 与 IO 层单测
pnpm nx test evidence-schema
pnpm nx test evidence-model-io

# 2. 用已有模型验证工作区发现与模型统计
pnpm nx build cli
pnpm evidence inspect --workspace ./my-workspace --json
```

> 参考关联：[`evidence-schema` 契约库](/libraries/evidence-schema) · [DSL 与 JSON Schema 参考](/reference/dsl-schema) · [工作区目录与 Git 管理](/reference/workspace-layout)
