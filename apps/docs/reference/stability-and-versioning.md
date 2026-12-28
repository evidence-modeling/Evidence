---
title: 当前交付协议与破坏性变更
description: 从 CLI、MCP 和导出文件识别当前协议，定位来源不符、交付漂移和无效输入。
docType: reference
nxProjects:
  - evidence-schema
nxTargets:
  - evidence-schema:test
covers:
  - libs/evidence-schema/src/model/document.ts
  - libs/evidence-api/schemas/api-projection.schema.json
---

# 当前交付协议与破坏性变更

接入时先记录实际运行的工具版本，再核对工作区来源、交付物结构和执行报告。文件路径以当前工作区的 `.evidence/` 为起点。请通过 `INDEX.md` 和清单定位文件。框架源码、私有 `dist`、示范服务、已移除的入口和固定磁盘布局都不提供兼容保证。

## 公开入口

| 接口     | 从哪里读取标识                                                                                                                                                                                                  | 何时停止                                                                                                               |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| CLI      | `evidence --version` 输出 `evidence/<SemVer>`，`evidence --help` 列出可用命令。生成的 CI 从应用仓库根的 `.evidence-cli-version` 读取精确版本。                                                                  | 安装失败、实际版本不符或所需平台包缺失时停止。命令失败须查看诊断和退出码。                                             |
| MCP      | `initialize` 后分别核对传输 `protocolVersion`、服务器信息与 `evidence/modeling` 能力中的版本 `2`，再查 `tools/list` 与 `get_state`。                                                                            | 缺少工作区、凭据无效、建模能力不匹配或传输失败时停止。业务回执另行核对。                                               |
| 模型     | `model/model.json` 的 `type` 为 `fm_model`，`id` 标识模型，`ruleLanguage` 为 `CEL`。按当前模型 Schema 校验，无独立格式版本。                                                                                    | `evidence check` 报结构、引用或规则错误时先修复模型。写入前发现来源变化应重新读取。                                    |
| OpenAPI  | `delivery/release/openapi.json` 为自包含文档，`openapi` 为 `3.1.0`，`info.version` 为 `0.0.0`。                                                                                                                 | 文件缺失、引用不能在文档内解析或字节摘要与清单不符时停止。                                                             |
| 实现任务 | `delivery/implementation/manifest.json` 和 `plan.json` 分别使用 `ImplementationManifest` 和 `ImplementationPlan`。按 `data.tasks[].taskId` 定位任务，再查 `operationRefs` 和 `obligationRefs`。无独立格式版本。 | `kind`、来源或计划摘要不符，或任务引用无法解析时停止。                                                                 |
| 验收计划 | `acceptance/evidence-acceptance.json` 的 `kind` 为 `AcceptancePlan`。读取 `data.flows`、`data.execution` 和 `data.obligations`。无独立格式版本。                                                                | `ACCEPTANCE_INPUT_INVALID` 表示输入无效，`ACCEPTANCE_INPUT_STALE` 表示输入已过期。两者都会在发出 HTTP 请求前阻断执行。 |

## 区分版本、快照和摘要

- CLI SemVer 标识安装包。MCP 传输版本、Evidence 建模协议 v3、app-server 配套协议、EML 和持久化模型是不同的契约。OpenAPI 中的版本字段不能用于判断 CLI 版本。
- 记录案例仓库和实际检出的提交 SHA，另记验证它的 CLI 版本和来源。候选包还需记录构建标识。
- `evidence inspect --digest --json` 输出 `sourceDigest`，反映源文件路径与字节。实现和验收文件用 `kind`、`source`、`data` 表达当前结构。`source.modelDigest` 标识规范化模型，`source.policyDigest` 标识交付策略。清单中的 `byteDigest` 用于核对具体文件。

## 破坏性变更

建模 v3 保留六个工具，改用路径读取内置指南，不转换 v2 请求。协议切换不改写既有模型文件。重新注册外部客户端、核对 `tools/list`、迁移提示和脚本后新建任务。旧授权与提案不可复用。见[建模 v3 升级说明](../how-to/ai-and-mcp#upgrade-to-modeling-v3)。

1. 保留用户模型、配置、手写文件和历史报告。同步更新当前消费者、CI 模板和测试，在工作区根执行 `evidence check`。遇到归属冲突时先保护本地改动，按[工作区迁移步骤](./workspace-layout#迁移已有工作区)解决冲突。
2. 用当前 CLI 执行完整的 `evidence export`，再运行 `evidence export --verify`。验证只比较字节。版本不符或输入过期时明确失败，不自动转换旧产物、安装旧工具或回退到框架源码。
3. 在获授权的隔离服务上独立运行[验收](../how-to/ci-gates)，核对实际执行的流程、步骤、跳过项和报告结论。`evidence impact` 与 `evidence diff` 用于分析两份业务模型及其接口的变化。

例如，仅修改模型名称后，`evidence export --verify` 返回 1，报告 `MODIFIED: .evidence/delivery/release/openapi.json`，不改动已发布文件。重新导出后再核验。

`evidence test` 和 `evidence verify acceptance` 会检查候选工作区和基线中已有的验收计划。旧的内联清单或未声明的顶层字段会触发 `ACCEPTANCE_INPUT_INVALID`，诊断中的 `candidate` 或 `baseline` 指明需要重新导出的工作区。请从对应版本的模型重建，不要把候选版的计划复制到基线。只有模型、从未导出过计划的基线仍可用于比较。
