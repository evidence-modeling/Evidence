# 建模工作台轨迹与评测回流

内置 Pi 每轮使用新的内存会话。桌面工作台和终端建模由运行时记录本轮状态，Pi 在同一条 `invoke_agent evidence-pi` 根跨度下记录实际生成的 `generate-model-response` 与 `execute_tool <工具名>`。内置 Agent 直接调用已授权的建模端口；这些工具跨度不表示请求经过外部 MCP 传输。手工提交 EML 或演练同样可以记录工作台阶段，不会凭空产生模型请求。

## 开启采集

默认关闭。使用支持 Langfuse v4 写入的自托管实例或云端项目时，在启动应用的同一环境中设置 `LANGFUSE_PUBLIC_KEY`、`LANGFUSE_SECRET_KEY` 和 `LANGFUSE_BASE_URL`。后者是实例根地址，省略时使用 `https://cloud.langfuse.com`。请使用对应区域的项目密钥和地址。应用通过 Langfuse SDK 向 `/api/public/otel/v1/traces` 发送带 Basic 认证的 OTLP/HTTP 请求。可用 `LANGFUSE_TRACING_ENVIRONMENT=development` 区分开发轨迹。参见 [Langfuse 的 OTLP 接入与字段映射](https://langfuse.com/integrations/native/opentelemetry)。

在仓库根目录复制模板，按需取消注释并填写 Git 忽略的 `.env.local`。用 Bash 或 Zsh 启动桌面：

```sh
cp .env.example .env.local
(set -a && source .env.local && set +a && pnpm desktop)
```

如需使用内部或本地 collector，在同一启动环境设置 `EVIDENCE_OTEL_ENDPOINT` 为完整的 OTLP traces URL，例如 `http://127.0.0.1:4318/v1/traces`。显式端点优先；用 `EVIDENCE_OTEL_HEADERS` 提供认证。多个请求头以逗号分隔，值中的逗号和百分号须百分号编码。

**v2 建模始终不导出正文。** 即使设置 `EVIDENCE_OTEL_CAPTURE_CONTENT=1`，仍不会从建模轮次导出用户输入、系统提示原文、模型回复或推理、EML、工具参数、回执原文、业务引用与凭证值。工具结果只保留允许的状态、修订、操作号摘要、回放结果等元数据；生成跨度记录模型、提供商、结束原因和可用的用量。缺失用量不当作实际用量为零，费用估算不等于网关账单。评测报告采用单独的允许字段，不复制原始网关记录或应用轨迹。

## 追踪一次任务

| 关注点           | 可核对的轨迹                                                                                                                                                                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 一个工作台任务   | 用 `gen_ai.conversation.id` 找编辑器会话，按 `evidence.task.id` 关联任务的多轮操作，再按 `evidence.turn.id` 分开看各轮。下一轮不继承旧推理消息或工具全文。                                                                                                                  |
| 工具实际结果     | 看 `evidence.tool.result_kind`、`evidence.operation.status` 和 `evidence.tool.attempt`，分开统计成功返回、业务拒绝、未知及失败。工具成功返回不代表保存或回放成功。结果未知只用 `inspect` 的 `operation` 视图查证，不重新发送写请求；用 `evidence.operation.id` 的摘要关联。 |
| 编译、写入与演练 | `compile`、`preflight`、`commit`、`inspect`、`rehearse` 和 `approval_wait` 记录实际运行阶段。批准等待与提交分开，演练另有实际通过状态和步数。`what_if` 是隔离推演，不是原模型提交，也不是交付验收。                                                                         |
| 停止原因         | `evidence.task.status` 与可用的 `evidence.task.pause_reason` 区分已完成、暂停、取消和失败。历史轨迹的 `sensor_loop`、`write_without_sensors` 属于旧工具链，不用于判断 v2 写入是否合格。                                                                                     |

`evidence.workbench.first_visible_ms` 是从本轮开始到运行时发出首条非开始结构事件的间隔，**不是**节点首次进入视口的实测等待时间。`evidence.workbench.first_write_ms` 对应首条确认提交事件，不代表 HTTP 验收通过。`longest_no_progress_ms`、`approval_wait_ms` 与 `fix_attempts` 分别帮助区分事件间隔、用户裁决等待和草稿修补；不能从这些字段推断网关响应时间。

遇到工具或生成错误，可按 `evidence.auto_failures` 查 `turn_error`；直连 Langfuse 时，自动失败还可能带 `eval-candidate` 标签和零分。一次已恢复的技术错误不等于最终业务失败，用户主动取消也不等于工具拒绝。批准、拒绝及撤销应以工作台事件和回执为准。

## 桌面反馈如何归属

已采集的建模提问实际写入时，桌面运行时将提交检查点与原轨迹关联。反馈只带信号和关联元数据，以 `evidence.feedback` 子跨度写入原轮；直连 Langfuse 时还以同名零分记录。不会导出手工改写的内容、提案差异或聊天正文。

| 信号                 | 实际触发                                                   |
| -------------------- | ---------------------------------------------------------- |
| `undo_ai_write`      | 撤销了可关联到原建模轮次的提交检查点。                     |
| `overwrite_ai_write` | 紧接建模提交的一次手工编辑，替换了该提交已改变的同一字段。 |
| `reject_patch`       | 可信宿主实际拒绝了该轮提出的待批准修改。                   |

检查点关联只在当前工作区会话内保留；同一检查点的同种信号不会重复记分。重开后不能从历史聊天恢复关联。“重新生成旧轮次”不再是反馈入口。要在本地核对，可用 collector 观察一次成功的建模提交和随后的撤销，比较 `evidence.feedback` 与原轮的 trace ID 和父跨度。

## 从轨迹到验收用例

1. 在 Langfuse 打开异常轨迹，按任务和轮次查看调用及阶段。只取定位失败所需的最小证据；没有导出的正文无法从轨迹还原。
2. 可通过 [**Add to → Dataset**](https://langfuse.com/docs/evaluation/experiments/datasets#create-items-from-production-data) 留下已人工复核的脱敏候选。轨迹是诊断线索，不是预期答案；候选不会自动加入回归门禁。使用获准的最小业务样例重现，并独立写明实际模型事实、权限、回放和来源应满足的断言。
3. 用真实的工作区宿主和 MCP SDK 做确定性本地验收，不需要模型、网关或 Langfuse：

   ```sh
   node --import tsx --conditions=@evidence/source .github/scripts/modeling-workbench.mjs --local
   ```

4. 真实网关评测使用同一仓库入口的 `--real-gateway`，先过本地门禁，再用独立空白工作区和真实 Pi 短任务运行。被评测模型只接收逐轮披露的材料；预期结果只用于断言。评测把实际发送给模型的工具面与本地 OTel 脱敏跨度分别核对，不依赖外部 Langfuse 导出。

真实网关性能取自专用收集器独立记录的网关根请求、用量、耗时和连接状态。关联键为 `x-evidence-eval-run`、`x-evidence-eval-turn` 和 `x-evidence-eval-generation`；请求重试和整理请求均纳入观察，不重复累计父子跨度，不以应用耗时代替网关耗时。请在获准的独立路由和额度下运行[工作台评测](../libs/evidence-evals/README.md)。本地验证不能代替真实模型表现、最终制品、桌面交互或目标服务 HTTP 的验收。
