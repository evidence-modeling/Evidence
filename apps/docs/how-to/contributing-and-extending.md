---
title: 贡献者与扩展开发指南
description: 新增 Nx 库、扩展建模查询并验证协议变更。
docType: how-to
nxProjects:
  - evidence-schema
  - evidence-mcp
  - evidence-evals
nxTargets:
  - evidence-schema:lint
  - evidence-mcp:test
  - evidence-evals:test
covers:
  - libs/evidence-protocol/src/modeling.ts
  - libs/evidence-mcp/src/modeling.ts
  - libs/evidence-evals/src/modelingWorkbench/index.ts
  - eslint.config.mjs
---

# 贡献者与扩展开发指南

本指南面向希望向 Evidence 贡献新包、扩展 MCP 能力表面或补充 Agent 评测用例的开发者。日常环境搭建与常规 Git 规范请先配合阅读根目录 [`CONTRIBUTING.md`](https://github.com/evidence-modeling/Evidence/blob/main/CONTRIBUTING.md) 与 [`docs/workspace-layout.md`](https://github.com/evidence-modeling/Evidence/blob/main/docs/workspace-layout.md)。

## 1. 新增 Nx 库的标准步骤

所有共享库统一放在 `libs/`（桌面端专用包放在 `libs/desktop/`），`apps/` 仅保留可运行入口（`cli`、`desktop`、`docs`）。

### 1.1 生成库骨架并配置 `package.json`

使用 Nx 生成器创建 TypeScript 或 React 库骨架后，必须核对或补齐以下四项契约：

1. **四维边界标签（`nx.tags`）**：[`eslint.config.mjs`](https://github.com/evidence-modeling/Evidence/blob/main/eslint.config.mjs) 通过以下四个维度强制单向依赖：
   - `type:*`：`type:lib`（库不得反向导入 `type:app`）
   - `layer:*`：按内向外为 `schema` → `domain` → `io` → `projection` → `orchestration`（或桌面端 `contract` / `service` / `ui` / `feature`）
   - `platform:*`：`universal`（零 `node:*` 或 DOM 依赖）｜ `node` ｜ `browser`（禁止直接导入 `electron`、`@modelcontextprotocol/sdk` 与 Pi SDK）
   - `scope:*`：`shared` / `model` / `api` / `acceptance` / `agent` / `mcp` / `desktop` / `evals`（生产代码禁止依赖 `scope:evals`）
   - 如 Node 包需要向浏览器端暴露纯计算子路径（如 `/delivery`、`/projection`），额外声明 `surface:browser-safe`。
2. **`@evidence/source` 条件导出**：在 `package.json` 的 `exports["."]` 中保留 `"@evidence/source": "./src/index.ts"`，确保 Vitest、Vite 与本地开发直接解析 `src/` 而非陈旧的 `dist/`。
3. **依赖声明与 `workspace:*` 协议**：运行时依赖必须写在直接导入它的子包 `package.json` 中（根目录仅放开发工具链）；工作区内部包互相依赖统一写 `"workspace:*"`（`@nx/dependency-checks` 会双向检查漏写或冗余依赖）。
4. **同步 TypeScript 项目引用**：安装依赖并用 Nx 更新项目引用，将改动一并提交。

```sh
pnpm install
pnpm exec nx sync
```

> 如果新增、删除了 Nx 包或调整了包间依赖，请对照 `pnpm exec nx graph` 更新 `docs/architecture/` 下受影响的 `.c4` 文件与 `i18n.zh-CN.json`。

## 2. 修改建模契约

`@evidence/protocol/modeling` 导出的 `modelingProtocol` 定义六个工具。客户端和宿主直接使用当前请求与响应 Schema，内部领域算子不是 Agent 工具。新查询优先扩展 `inspect` 的有界视图，不为每项能力另发工具。编辑通过 EML 编译器和 `execute`，领域规则仍归已有领域库。运行时绑定工作区、主体与授权，MCP 负责传输。请求与响应检验、生成 Schema 和双语工具参考一起更新。测试读取范围、拒绝、过期的模型修订以及持久化回执，不对 Agent 暴露内部算子 Schema。

## 3. 验证建模行为

为当前工具和权限编写独立的业务预期，先验证协议、运行时和传输，再把可复现的业务事实加进[工作台评测](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-evals/README.md)。不要把录制的旧工具历史当成用例答案。本地测试不能证明线上模型效果、真实网关性能或目标服务 HTTP 验收通过。把观测答案和时间用于诊断，不当作事实依据。

## 4. 提交 PR 前的检查

```sh
# 检查受影响项目的 lint（含包边界规则）与类型
pnpm exec nx affected -t lint,typecheck

# 检查 TypeScript 项目引用
pnpm exec nx sync:check
```

- **修改发布契约**：运行 `pnpm schemas:generate`，检查并提交生成的 JSON Schema。CI 会重新生成并检查是否有新增、修改或删除的文件。
- **修改文档或架构图**：运行 `pnpm docs:build`，构建中英文文档站、LikeC4 交互站和静态 PNG。

影响公开案例时，在对应案例仓库重新导出并核验。

## 延伸阅读

- [Living C4：维护架构图](/architecture/living-docs) — 更新 LikeC4 模型与翻译，并生成双语架构图。
- [Agent 驾驭架构与工程约束](/architecture/agent-harness) — 建模运行时约束、评测边界和仓库导入规则。
- [MCP 工具清单与写入边界](/reference/mcp-tools) — 查看现有全部 MCP 工具名称与只读/写入语义。
- [采集 OTLP / Langfuse 建模轨迹](/how-to/observability) — 配置追踪采集并读取建模元数据。
