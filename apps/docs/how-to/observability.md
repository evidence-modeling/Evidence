---
title: 采集 OTLP / Langfuse 建模轨迹
description: 按需配置 OTLP 或 Langfuse，读取建模 v2 的元数据轨迹。
docType: how-to
nxProjects:
  - evidence-agent
nxTargets:
  - evidence-agent:test
covers:
  - libs/evidence-agent/src/telemetry/otlpTelemetry.ts
  - libs/evidence-runtime/src/modeling/workbenchTrace.ts
---

# 采集 OTLP / Langfuse 建模轨迹

观测默认关闭。若需核对模型用量、工具和执行阶段耗时或任务状态，请在启动工作台前配置。

## 第一步：选择上报目标并启动桌面端

在启动 Evidence 桌面端（或运行 `pnpm desktop`）的**同一个终端会话**中配置以下任意一种导出目标：

### 方案 A：本地 OTLP/HTTP Collector（推荐本地调试）

```sh
export EVIDENCE_OTEL_ENDPOINT=http://127.0.0.1:4318/v1/traces
pnpm desktop
```

（可选）如需附带自定义认证请求头，设置 `EVIDENCE_OTEL_HEADERS`（多个头以逗号分隔，值中的逗号或百分号需百分号编码）。

### 方案 B：Langfuse（云端或自托管）

```sh
export LANGFUSE_PUBLIC_KEY=pk-lf-...
export LANGFUSE_SECRET_KEY=sk-lf-...
export LANGFUSE_BASE_URL=https://cloud.langfuse.com   # 自托管实例替换为实际根地址
export LANGFUSE_TRACING_ENVIRONMENT=development
pnpm desktop
```

应用通过 Langfuse SDK 向 `${LANGFUSE_BASE_URL}/api/public/otel/v1/traces` 发送 OTLP/HTTP 数据。请使用对应区域的项目密钥和地址，自托管实例需支持 Langfuse v4 写入。`LANGFUSE_TRACING_ENVIRONMENT` 可用于区分开发与生产。显式配置 `EVIDENCE_OTEL_ENDPOINT` 时，应用选用该端点。

## 第二步：读取建模 v2 轨迹

按 `evidence.task.id` 聚合任务，按 `evidence.turn.id` 定位本轮。工作台为被追踪的每轮记录一个 `invoke_agent evidence-pi` 根节点。`generate-model-response` 对应实际模型请求，包含模型、服务商、耗时和可取得的用量（如有报告，再分缓存及推理 Token）；缺失不记作零。`execute_tool <工具名>` 对应工具调用。实际执行的编译、持久化、审批等待、查证及演练等可能另有阶段节点。用任务状态和暂停原因区分请求已结束与业务完成；模型结束原因不能证明已保存。

v2 轨迹中的操作号为摘要。查证未知写入时，要用工作台或 CLI 回执里的原操作 UUID，不用轨迹中的摘要。工作台事件耗时既不是网关耗时，也不能证明渲染层何时显示。请求计数、连接状态和实际网关耗时以独立网关记录为准。

## 第三步：保护业务正文

建模 v2 不导出用户原文、模型回答或工具负载，即使设置 `EVIDENCE_OTEL_CAPTURE_CONTENT=1` 也不导出。轨迹仍含元数据，仅存入获准的系统，分享给有权人员。用观测的时间和状态排查问题，另行编写业务验收条件。本地工作台验收、目标服务 HTTP 与真实网关性能应分别验证。
