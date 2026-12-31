---
title: 五分钟快速体验
description: 用桌面内置模板体验建模，或通过 CLI 检查、回放并导出已有工作区。
docType: guide
nxProjects:
  - cli
nxTargets:
  - cli:build
covers:
  - apps/cli/src/commands/story.ts
---

# 五分钟快速体验

## 在桌面端打开模型

1. 安装并启动桌面端。[安装与环境准备](./installation)
2. 在首页展开「业务模板」，在「商品询价采购」卡片中点「用模板新建项目」，选择保存位置并创建项目。已有项目时，点击「打开本地项目」（`Cmd/Ctrl+O`），选择包含 `.evidence/` 的目录。
3. 从「故事导航」选一条故事。点「验证流程」查看模型模拟执行了几步。选中付款操作卡，点「查看依据」核对谁申请、谁确认，以及截至该步的结果。按 `Shift+D` 在同一步核对接口和字段。例子写错时点「这里不对」；要试另一种走法，点「还有其他情况」。[逐步验证与纠正](../how-to/story-and-whatif)
4. 按 `Cmd/Ctrl+E` 打开交付中心，查看模型检查结果与投影后的 OpenAPI 操作。[建立自己的模型](./first-model)

## 检查并导出已有工作区

打开终端，进入包含 `.evidence/model/` 的工作区根目录，例如刚保存的项目。若使用旧版案例，先按[迁移说明](./examples#sample-migration)处理工作副本。

```sh
evidence --version
evidence check
evidence story list
evidence story verify
evidence export
evidence export --verify
```

- `check` 检查模型结构与规则。
- `story list` 查看所有故事。用 `story show <id>` 查看一条故事，用 `story verify <id>` 离线验证；省略验证命令的 ID 就检查全部故事。没有故事、仅有叙述或有故事未通过时，验证命令返回非零退出码。它不会请求服务。
- `export` 写入发布契约和验收计划。`export --verify` 逐字节核对已发布文件。

从 `.evidence/INDEX.md` 查看产物索引。接口契约在 `.evidence/delivery/release/openapi.json`，HTTP 验收计划在 `.evidence/acceptance/evidence-acceptance.json`。用 `evidence inspect-plan --summary` 查看流程、步骤和检查数量。标准导出不含 Scalar 或 Bruno；如需这些工具，见[导出选项](../reference/cli#export)。

## 运行完整采购应用

按[采购应用 README](https://github.com/evidence-modeling/example-commodity-rfp/tree/48bd63d77ef59af2b37171bc6e261b297c7f0557#readme) 准备应用依赖。在案例仓库根目录执行以下命令。安装脚本按 `.evidence-cli-version` 获取固定版本，无需检出 Evidence 源码或全局安装 CLI。

```sh
git fetch origin 48bd63d77ef59af2b37171bc6e261b297c7f0557
git switch --detach 48bd63d77ef59af2b37171bc6e261b297c7f0557
scripts/install-evidence
scripts/evidence --version
scripts/evidence export --verify
npm --prefix frontend ci
(cd frontend && npx playwright install chromium)
scripts/accept --with-ui
```

更多公开模型和各案例的运行说明见[分级案例与工作流](./examples)。
