---
title: evidence-delivery-pipeline
description: 编排工作区的 OpenAPI 发布、验收套件与受管 CI。
docType: library
nxProjects:
  - evidence-delivery-pipeline
nxTargets:
  - evidence-delivery-pipeline:build
  - evidence-delivery-pipeline:test
  - evidence-delivery-pipeline:typecheck
  - evidence-delivery-pipeline:lint
covers:
  - libs/evidence-delivery-pipeline/src/index.ts
  - libs/evidence-delivery-pipeline/src/renderDeliverables.ts
  - libs/evidence-delivery-pipeline/src/syncWorkspacePipeline.ts
  - libs/evidence-delivery-pipeline/src/syncDeliverables.ts
  - libs/evidence-delivery-pipeline/src/githubActionsProjector.ts
  - libs/evidence-delivery-pipeline/github-actions/*.yml
---

# `evidence-delivery-pipeline`

`@evidence/delivery-pipeline` 是 CLI 与桌面服务使用的 Node 工作区编排层，组合 [OpenAPI 投影](/libraries/evidence-api)、[验收编译器](/libraries/evidence-acceptance-compiler) 和 [套件渲染器](/libraries/evidence-acceptance)。

- `renderDeliverables(model, options)` 校验并返回 OpenAPI、工作区导航，以及验收范围内的紧凑 HTTP 计划、能力卡、任务计划和业务调用说明。离线 Scalar 和 Bruno 集合与映射分别由 `delivery.docs` 和 `delivery.bruno` 选择，默认关闭。宿主发布这些产物。交付 Markdown 只依赖同次发布的 JSON，见[离线重建](../reference/cli#render)。
- `projectStoryReports` 为每条原故事生成报告，保留 `scenes`，并在 `replay.steps` 中展开调用实例和接口绑定。`.evidence/stories/stories.json` 保存含 `kind: "StoryReports"`、`source` 和 `stories` 数组的对象。`renderStoryReports` 据此生成同目录下的 `story.md`。两份文件都不是模型源，回放也不是在线验收。
- `.evidence/markdown.json` 的 `data.hasResourceWrites` 记录故事执行计划中是否有资源写操作，供离线重建完整工作区索引时决定是否提示使用聚合 ETag。该布尔值参与发布摘要计算。若清单缺少此字段，请从对应版本的模型重新运行 `evidence export`。
- `planWorkspaceDeliverables` 解析生效配置并准备交付计划；`verifyWorkspaceDeliverables` 比较计划与现有文件字节；`commitWorkspaceDeliverables` 通过模型 I/O 提交产物。
- `syncWorkspacePipeline` 使用 `createWorkspaceRevisionGuard` 防止旧修订的 OpenAPI 或验收产物覆盖新修订；`compileWorkspaceAcceptanceBaseline(effectiveConfig, model)` 对内存基线采用相同的契约校验。
- `scaffoldWorkspace` 初始化工作区。`githubActionsProjector` 从随包附带的原生 YAML 模板生成受管 GitHub Actions 工作流。模板调用 `evidence verify` 执行门禁。`renderWorkspaceIndex` 和 `renderAgentsEntryBlock` 生成导航内容。

CLI 使用 `pnpm evidence export` 发布或 `pnpm evidence export --watch` 与桌面保持相同的按配置自动同步行为，使用 `pnpm evidence export --verify` 检查漂移。浏览器应直接使用编译器，或通过 IPC 调用桌面服务。

每次同步共用一个模型修订；`delivery/release/delivery-status.json` 单独记录 `pendingAssumptions`，不把审核内容写入 OpenAPI 或 Bruno，也不因待确认项截断演练。

```sh
pnpm nx run-many -t lint,typecheck,test -p evidence-delivery-pipeline
```
