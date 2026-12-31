---
title: 十五分钟建立第一个模型
description: 用有明确权限的建模任务起草模型、核对 CEL 派生、导出 OpenAPI 3.1 并验收测试服务。
docType: guide
nxProjects:
  - cli
  - desktop
nxTargets:
  - cli:build
covers:
  - apps/cli/src/commands/check.ts
  - apps/cli/src/commands/export.ts
---

# 十五分钟建立第一个模型

<script setup>
import DemoFilm from '../.vitepress/theme/DemoFilm.vue'
</script>

从一段业务材料出发，检查模型和 CEL 派生金额，再导出 OpenAPI 3.1 并对测试服务执行验收。

## 准备条件

- 启动桌面工作台。要用自然语言提问，在设置（`Cmd/Ctrl+,`）中配置云端模型或 Ollama 等本地端点。详见[配置 AI 助手与 MCP](../how-to/ai-and-mcp)。
- 确保默认项目目录可写；如果要自选保存位置，可准备一个可写的空目录。
- 若要运行最终的 HTTP 验收步骤，需另备一个按导出契约实现的测试服务。

## 第一步：打开项目，说明双方约定

要从自己的材料起草，先建空白项目。不使用 AI 时，也可以打开[案例索引](./examples)里的商品采购工作区跟练。模板能离线打开，其中的角色、金额和时限是示例，不是你的业务约定。

> 采购方向供货方订购 3 件商品，每件 15 元，总价由系统核算。付款后采购方提交交付申请，供货方应在申请发起后 72 小时内交齐并提供发货单。开票要有付款和交付回执。

把原文填入空白项目，选「生成第一版故事」。有了故事后，先用「先讨论」只读提问：“哪些单据证明到账和交付？哪一步开始计时？”手工改示例可在卡片上点「这里不对」，预览并授权本次保存。请 AI 改时另选「提出修改」，说明范围再发送。受保护的变更仍需单独批准。详见[讲述和修订故事](../how-to/ingestion-and-progressive-modeling)。

## 第二步：核对计算规则与示例

1. 选中交货申请，询问 72 小时从哪步起算、哪份原件证明按时交齐。打开来源与双方约定核对。
2. 按 `Cmd/Ctrl+1` 打开业务概念词典，查 `total_amount_minor`。它必须来自 CEL 规则 `quantity * unit_price_minor`，不应允许调用方传入冲突的总价。经报价签约按双方同意的报价条款处理。详见[锁定 CEL 派生与能力输出](../how-to/cel-derivation)。
3. 在「故事导航」选中直签示例，点「验证流程」。3 件商品合计应为 4,500 分。点操作卡上的「查看依据」，核对本步结果；从「还有其他情况 → 凭证缺失」试试少了付款回执能否开票。缺示例或验证未完成都不算通过。按 `Cmd/Ctrl+E` 在交付中心另查发布阻断项、接口与样例。

## 第三步：导出契约并分派实现任务

安装 CLI 后，将 `MODEL_DIR` 设为刚保存的工作区目录。

```sh
MODEL_DIR="/path/to/商品订单"
evidence check --workspace "$MODEL_DIR"
evidence export --workspace "$MODEL_DIR"
evidence export --workspace "$MODEL_DIR" --verify
```

如需对照完整模型，可打开[案例索引](./examples)中的商品采购工作区，并将 `MODEL_DIR` 指向它的根目录。

将生成的入口与切片索引（而非冗长的自然语言 Spec）交给前后端开发者或编码助手：

- 从 `.evidence/INDEX.md` 进入 `tasks.md` 领取三类任务，按链接查阅能力卡和 `interactions.md`。发布清单提供单卡的稳定入口。
- `.evidence/delivery/release/openapi.json` 是用于代码生成的自包含 OpenAPI 3.1 契约。运行 `evidence export --docs` 后，保留 Scalar 资源并打开 `.evidence/delivery/docs/index.html` 即可离线查阅。
- `.evidence/acceptance/evidence-acceptance.json` 是 `evidence test` 使用的紧凑计划。用 `evidence inspect-plan --summary` 查看数量，用 `.evidence/delivery/implementation/triage.json` 排查失败。如需回放请求，运行 `evidence export --bruno`；两项都需要时用 `--all`。核验时沿用导出选项。

你可以给编码助手下达明确提示：

> 「请从 `.evidence/INDEX.md` 打开 `tasks.md`，按指定实例读取能力卡。服务端按规则核算 `total_amount_minor` 并验证覆盖拒收。客户端按场景提交允许的字段。用 `evidence test` 验证服务。在产品仓库按角色和 HAL 动作编写前端测试。」

更多上下文划分技巧详见 [用 Evidence 驱动 AI Coding](../how-to/ai-coding-workflow)。

## 第四步：对运行的测试服务执行黑盒验收

启动你的后端服务并保证测试账本为空，在严格归属模式下配置本地测试主体凭证（`EVIDENCE_ACCEPTANCE_AUTH_PROFILES` 或 `--auth-profiles`），将 `TEST_URL` 替换为服务地址后执行：

```sh
TEST_URL=http://127.0.0.1:8080
evidence test --workspace "$MODEL_DIR" --target "$TEST_URL" --verbose
```

若测试出现红灯，先对照 `.evidence/delivery/implementation/triage.json` 与第一条失败步骤的状态码排查（例如尝试手填总价时是否返回预期的 `422 input.forbiddenField`，或 `Location` / HAL `_links` 是否可继续追踪后续步骤）；也可以在桌面端按 `Shift+D` 切入工程视角，直接对运行中的测试服务做单步链式联调。[了解三道关卡各自的职责](../concepts/three-gates)

<span id="演示-·-从原文起草并审阅三份凭证"></span>

## 直签与报价签约怎样核对？

以下旧录屏用于说明业务示例，按钮和任务操作以本页步骤为准。

<DemoFilm scene="draft-review" title="从采购原文起草并确认业务口径">
  这份直签草稿的总价是 3 × 1,500 = 4,500 分。核对交付申请的时间和 72 小时后的截止时间，再确认 AI 提出的待定事项。
</DemoFilm>

切换到参考示例 `commodity-rfp` 的 `order-from-quotation` 时，经报价签约的另一笔订单为 12 × 1,250 = 15,000 分。两条路径都由服务端核定总价。
