---
title: Agent 驾驭架构与工程约束
description: 工作台短任务、六工具建模协议与确定性交付检查。
docType: architecture
nxProjects:
  - evidence-agent
  - evidence-protocol
  - evidence-runtime
  - evidence-mcp
  - evidence-sensors
  - evidence-evals
  - evidence-model-session
covers:
  - libs/evidence-agent/src/harness/piModelingRunner.ts
  - libs/evidence-runtime/src/modeling/agent.ts
  - libs/evidence-runtime/src/modeling/workbench.ts
  - libs/evidence-protocol/src/modeling.ts
  - libs/evidence-mcp/src/modeling.ts
  - libs/evidence-sensors/src/sensorsEngine.ts
  - eslint.config.mjs
---

# Agent 驾驭架构与工程约束

Pi 是 Evidence 的内置建模助手。它从业务文字理解意图、查证并起草局部修改；运行时负责授权和模型事务；业务人员负责补齐事实、裁决歧义及批准高影响变更。Nx 和 ESLint 在开发期另行约束源码包边界。

## 一轮任务如何运行

1. 从桌面底部「AI 指令」发送的任务与 CLI [短任务](../reference/cli#modeling-workbench)都绑定目标、权限和当前模型版本。桌面主进程负责窗口授权、可信确认和转发；CLI 运行时拥有写入租约。
   业务视角的普通消息只读。AI 可以指出这条消息提出了修改，但不能借此获得写权限。用户核对原话和对象并确认后，才会另起一次修改任务。后续普通消息仍是只读；受保护的变更仍需单独审批。
2. `createModelingTask` 为当前轮准备原话、选区和经核实的必要材料。`createPiModelingRunner` 每轮启动内存 Pi 会话，关闭工作区技能、扩展、上下文文件发现以及内置文件和 Shell 工具。它不重放旧对话，也不生成滚动摘要。只有提供商在尚未输出时确认上下文溢出，且能移除较早、可重新读取的工具结果来缩小输入，才会自动重试模型请求。每次按路径读取一篇内置指南，按需沿索引链接或诊断给出的路径继续阅读。
3. Pi 直接调用运行时建模端口，外部 MCP 只做同一[工具契约](../reference/mcp-tools)的传输适配。只读任务没有写工具，也没有审阅工具。回放、手写 EML 和交付检查并不需要访问模型服务。
4. 「画布 AI 对话」用调用回执展示过程。临时回答快照只含可展示的正文，不占用来源、预检、批准、提交和回放的事件序号。正式回答须通过引用、权限和版本核验。切换选区不会把运行中的任务改绑到另一张单据；点击引用时按当前版本重新查证。

业务事实只以 `.evidence/model/` 为准。后续问题可承接同一任务的目标和仍有效的引用，例如“如果只收到一笔呢”，但不重放前一轮推理。旧会话、工具历史、草稿和授权不能接续为新任务的执行状态。

只要核对或修订仍有进展，助手就继续处理。运行时记录用量，但不为建模任务设置配额。缺少必要事实、需要批准或反复遇到相同错误时，任务会暂停。模型容纳不下输入（`context_overflow`）或输出被截断（`output_truncated`）时，可缩小选区或拆分请求；如果已发起提交，先查回执再决定是否重试。正在运行的任务可在编辑器里停止。

## 写入与验收的边界

- `execute` 接收有界 EML。编译器解析业务引用，生成相对当前版本的变更计划；不会执行任意代码、直接覆盖文件或保存另一份模型源程序。预检和局部修补不提交模型。
- 运行时检查版本、摘要和权限，在同一工作区写入并核对持久化结果。只有可信宿主可以对具体提案批准或拒绝；版本变化使旧提案失效。连接断开后按原操作号查证，不重发。当前会话中符合条件的已提交修改可以撤销。
- 任务结束、保存和回放是三个独立结果。助手解释业务内容；是否写入看对应操作的保存回执，回放结论只适用于当时的模型版本。一次成功不能替另一笔结果未知的操作作证。过程记录里的某次检查失败也不意味着最终版本仍有该问题。
- 保存允许存在业务缺口。确定性引擎执行正式回放或隔离假设推演；推演不写模型，也不让正式回放变成通过。交付仍需分别执行[三道关卡](../concepts/three-gates)：静态检查、契约导出与兼容性，以及对授权服务的 HTTP 验收。

## 工程约束与验证证据

- Agent、协议、运行时、传输和领域模型分别拥有自己的职责。渲染进程经受控接口读取投影或提出操作，不持有文件写入能力。开发期边界见[架构总览](./index)与[贡献指南](../how-to/contributing-and-extending)。
- [OTLP / Langfuse 观测](../how-to/observability)默认关闭。建模轨迹记录元数据、生成与工具耗时、任务结果以及可用的实际用量，不附带业务正文。应用轨迹不能替代独立网关计量。
- 本地契约、事务和回放验证不代表最终安装包、目标服务真实 HTTP、桌面交互、真实网关或性能门禁通过。分别签收这些证据，不以助手的自然语言判断代替产品结果。
