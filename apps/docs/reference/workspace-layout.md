---
title: 业务工作区文件结构与 Git 管理
description: .evidence/ 目录树结构、共享配置 config.json、Git 提交与忽略边界以及外部编辑冲突检测说明。
docType: reference
nxProjects:
  - evidence-model-io
  - cli
nxTargets:
  - evidence-model-io:test
covers:
  - libs/evidence-model-io/src/workspace.ts
  - libs/evidence-model-io/src/workspaceConfig.ts
---

# 业务工作区文件结构与 Git 管理

每个 Evidence 业务工作区在项目根目录下维护一个 `.evidence/` 目录。对已有目录可执行 `pnpm evidence init --workspace <dir> --name <名称>` 初始化（不会覆盖已存在的 `.evidence/`）。

## 目录结构

```text
my-business-project/
├── AGENTS.md                           # 受管 Evidence 区块；CLAUDE.md 仅在已有时同步
├── .evidence/
│   ├── INDEX.md                        # 生成的工作区导航
│   ├── markdown.json                   # Markdown 重建范围与输入摘要
│   ├── config.json                     # 工作区配置
│   ├── model/                          # 领域模型唯一真相源（Git 必提交）
│   │   ├── model.json                  # 清单与 entryContextRefs
│   │   ├── entities/*.json             # 上下文、参与方、角色与业务凭证
│   │   ├── relationships/*.json        # references 与 plays_role 关系
│   │   ├── rules/*.json                # CEL 派生、前置、完成与违约规则
│   │   ├── stories/story--<slug>.json  # 一条故事的幕、叙述、操作和引用
│   │   ├── assumptions/*.json          # 待确认假设
│   │   └── disputes/*.json             # 争议回放
│   ├── delivery/
│   │   ├── release/                    # openapi.json、topology.json、interaction-map.json、delivery-status.json
│   │   ├── docs/                       # 按需：index.html 与本地 Scalar 资源
│   │   ├── development/                # 按需发布 manifest.json、types/ 与 mock/
│   │   └── implementation/             # manifest.json、slices/、共用协议和排查依据
│   │       ├── plan.json               # 任务、批次与验收选择器
│   │       ├── tasks.md                # 分派任务
│   │       └── interactions.md         # 按角色和调用实例组织的业务说明
│   ├── acceptance/
│   │   ├── evidence-acceptance.json     # 紧凑 HTTP 验收计划
│   │   ├── evidence-output-digests.json # 受管验收产物摘要
│   │   ├── bruno-tool-binding.json      # 按需：Bruno 步骤与覆盖映射
│   │   └── bruno.json / *.bru           # 按需：Bruno 集合和生成的 README.md
│   ├── stories/                        # stories.json 及据此重建的 story.md
│   ├── derived/                        # compile / lineage 生成的快照与溯源图
│   ├── reports/                        # verify 与 test --write-reports 写出的运行报告
│   └── cache/                          # 本地缓存与内置会话日志（应由 .gitignore 忽略）
└── .github/workflows/
    ├── evidence-contract-gate.yml      # 受管静态检查与 oasdiff 门禁
    ├── evidence-acceptance.yml         # 受管 HTTP 服务验收工作流
    └── evidence-contract-fuzz.yml      # 受管 OpenAPI 契约模糊测试工作流
```

`.evidence/model/stories/` 是唯一的故事源目录。每份 [Story](./dsl-schema) 有独立的 `id`，文件名中的 `<slug>` 不是引用标识。`.evidence/stories/` 存放生成的报告，不能作为故事源导入。

源目录下可以嵌套子目录。模型根下其他目录中的 `.json` 文件会触发 `source.tree.unknown`，也会影响工作区摘要。请把笔记、备份等放在 `.evidence/model/` 之外。读取和监听均跳过 `generated/`、`__pycache__/` 和以点开头的路径段。

## 核对并重新发布

每份故事源都必须是带 `scenes` 的 `type: "story"` 对象。

1. 停止 `export --watch`，关闭桌面工作区。保留模型、配置、手写绑定、工作流、发布物和历史报告，记录 CLI 和桌面端版本。凭据保留在安全存储中。
2. 在工作区根运行 `evidence check` 和 `evidence story verify`，分别核对静态检查和离线回放。检查故事和步骤 ID、规则反例、假设和争议引用，以及重复调用的绑定。
3. 按[当前交付协议](./stability-and-versioning)同步更新消费者、模板和测试，按需启用下列离线文档或 Bruno 配置。遇到 `WORKFLOW_NOT_MANAGED` 或文件归属不明时，先备份并移开自行维护的文件，保留本地改动。
4. 从当前版本和基线各自的模型运行 `evidence export` 和 `evidence export --verify`，两次使用相同选项。不要拼接不同发布的文件。用 `evidence inspect-plan --summary` 核对数量，再[按流程核对样例与检查](../libraries/evidence-acceptance)。可用 [`render`](./cli#render) 在只含本次发布 JSON 的副本中重建 Markdown。
5. 在获授权的隔离环境运行 [HTTP 验收](../how-to/ci-gates)，核对执行数和结论。中途失败时停止写入，保留诊断并修复当前消费者或模型，再重新导出和验收。

## 共享设置

在桌面端打开工作区后，按 `Cmd/Ctrl+,` 进入「项目与交付」。保存后会把完整设置写入 `.evidence/config.json`，请将这个文件随模型提交。CLI 与 GitHub Actions 从同一文件读取默认值。下面是一个采用内置默认值的配置。

```json
{
  "delivery": {
    "agentsMd": true,
    "githubWorkflows": true,
    "docs": false,
    "bruno": false
  },
  "acceptance": {
    "timeoutMs": 5000,
    "concurrency": 4,
    "allowDrift": false,
    "allowPending": false
  }
}
```

`timeoutMs` 必须为 500–120000 的整数，`concurrency` 必须为 1–32 的整数。`allowPending` 仅作用于 `dod` 门禁。成功响应使用固定媒体类型 `application/hal+json`，操作方法和输入 Schema 由 OpenAPI 3.1 声明。

发布目录中的 `openapi.json` 是自包含文档，所有引用均指向文件内部。`topology.json` 记录业务上下文、异步缝隙与变化点，`interaction-map.json` 列出角色、入口关系、状态迁移和错误分类。从 `stories/story.md` 按幕阅读故事，或在 `stories/stories.json` 的 `stories[].replay.steps[].bindings[]` 核对每次调用的接口绑定。

默认不生成离线文档或 Bruno 集合。将 `delivery.docs` 设为 `true` 后，保留同目录资源并打开 `.evidence/delivery/docs/index.html` 即可离线浏览 Scalar。将 `delivery.bruno` 设为 `true` 后，可按 `acceptance/README.md` 回放请求。两者都不是 `evidence test` 的前提。

只用一次时，可运行 `evidence export --docs`、`--bruno` 或 `--all`（两者），核验时重复相同选项。桌面、监听和 CI 读取共享设置。若在本次导出范围内停用某项，`--verify` 会报告遗留产物，下次导出会清理可确认归属且未经修改的文件。遇到本地修改时，先备份并将手写内容移出受管目录。

CLI 显式参数优先于共享设置。配置中的未知字段会导致校验失败；未指定的字段采用内置默认值，不从发布产物推断。`evidence init --no-github` 会写入工作流关闭设置。

将 `delivery.agentsMd` 设为 `false` 可关闭 CLI 对根目录 Agent 文件中 Evidence 区块的同步和校验；仍会生成工作区索引。

关闭 GitHub Actions 工作流会停止该类文件的同步与校验；GitHub 会继续识别已提交的工作流。桌面端及 `evidence export --watch` 在已保存模型通过校验后刷新发布契约和所选验收产物。模型校验阻断或验收目录存在外部修改时保留上一版契约与验收套件。待确认假设只记入 `release/delivery-status.json`，不会截断编译。CI 通过 `evidence verify contract` 严格检查。

### 可选开发产物

将以下片段合并到 `.evidence/config.json`。两个列表均可省略，省略 `delivery.development` 时全部关闭。未知或重复的目标会导致校验失败。

```json
{
  "delivery": {
    "development": {
      "types": ["typescript"],
      "mock": ["http", "msw"]
    }
  }
}
```

| 选择                        | `.evidence/delivery/development/` 下的文件                                                               |
| --------------------------- | -------------------------------------------------------------------------------------------------------- |
| 任一目标                    | `manifest.json` 记录目标、路径、生成器版本、输入与输出摘要、覆盖范围和缺口，不含自身摘要。               |
| `types` 包含 `typescript`   | `types/api.d.ts` 由固定版本的 `openapi-typescript` 根据发布的 OpenAPI 3.1 Schema 生成。                  |
| `mock` 包含 `http` 或 `msw` | `mock/scenarios.json` 记录两个入口共用的有序请求和响应。只有 `http` 启用 [`evidence mock`](./cli#mock)。 |
| `mock` 包含 `msw`           | `mock/msw/handlers.ts` 导出 `handlersFor` 和 `reset`。下游项目自行安装 MSW、注册 worker 并管理启停。     |

桌面保存和 `export --watch` 按相同选择同步，不会启动服务。停用某个目标时，移除对应选项后执行完整的 `evidence export` 和 `evidence export --verify`。只有归属可核验且未经修改的受管文件才会删除。发生冲突时，保留本地修改，将手写声明或处理器移出受管路径再重试。全部关闭后仍能直接使用 OpenAPI 和 HTTP 计划，无需安装 TypeScript 或 MSW。参见[采购签约与场景回放](../guide/examples#采购签约与场景回放)。

## Git 提交与忽略边界

| 路径                                           | 职责与提交建议                                                                            |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `.evidence/config.json`                        | 桌面端、CLI 与 CI 共同读取的交付和验收设置，随模型提交。                                  |
| `.evidence/model/`                             | 业务真相源，每次模型修改后随 PR 一并提交与评审。                                          |
| `.evidence/delivery/`、`.evidence/acceptance/` | 发布契约、能力卡、验收计划与已启用的可选产物。提交前用 `export --verify` 核验。           |
| `.github/workflows/evidence-*.yml`             | `export` 托管的 CI 工作流，置于业务仓库根目录（跳过可传 `--no-github`）。                 |
| `.evidence/stories/`                           | `export` 生成 `stories.json` 和 `story.md`。随发布契约提交，使用 `export --verify` 校验。 |
| `.evidence/cache/`、`.evidence/reports/`       | 运行时本地会话与单次测试报告，建议保留在 `.gitignore` 中。                                |

## 持久化与冲突检测

- 桌面工作台在轮次自动生效或手动编辑后会自动异步落盘（`Cmd/Ctrl+S` 可立即刷盘并触发交付产物同步），采用临时文件与单文件原子替换。
- 当外部（如 `git checkout` 或其他编辑器）改写磁盘上的 `.evidence/model/` 时，CLI 运行时通过摘要对比检测到外部变动并在状态栏提示。此时本地写入暂停，点击 **「重新加载」** 会以磁盘最新内容为准并放弃当前窗口尚未写出的局部改动。
