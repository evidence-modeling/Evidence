---
title: DSL 与 JSON Schema 参考
description: FM 模型清单、实体、关系、规则和故事源文件的 JSON Schema、标识符与操作语义。
docType: reference
nxProjects:
  - evidence-schema
nxTargets:
  - evidence-schema:test
covers:
  - libs/evidence-schema/schemas/*.schema.json
  - libs/evidence-delivery-contracts/schemas/workspace-config.schema.json
  - libs/evidence-schema/src/model/*.ts
  - libs/evidence-schema/src/story/*.ts
---

# DSL 与 JSON Schema 参考

Evidence 使用语言无关的 JSON AST 描述履约模型，规则语言固定为 `CEL`。模型契约由 `@evidence/schema` 发布，工作区配置契约由 `@evidence/delivery-contracts` 发布。

- [`model.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/model.schema.json)
- [`entity.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/entity.schema.json)
- [`relationship.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/relationship.schema.json)
- [`rule.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/rule.schema.json)
- [`story.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/story.schema.json)
- [`story-catalog.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/story-catalog.schema.json)（故事数组，不是额外的源文件）
- [`workspace-config.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-delivery-contracts/schemas/workspace-config.schema.json)
- [`compiled-model.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/compiled-model.schema.json)（`evidence compile` 输出的编译文档快照）
- [`traceability.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/traceability.schema.json)（`evidence lineage` 输出的属性追溯图）

## 1. 模型清单（`model.json`）

声明模型标识、名称、规则语言以及核心校验入口 `entryContextRefs`（Context UUID 列表）：

```json
{
  "type": "fm_model",
  "id": "commodity-rfp",
  "name": "商品询价与订单签约",
  "ruleLanguage": "CEL",
  "entryContextRefs": ["c4ba2d7b-cf05-58b9-95e4-d24365c36c34"]
}
```

## 2. 业务对象（`entities/*.json`）

每个实体具有全局唯一 UUID `id`、用于文件名与路由派生的唯一业务键 `key`、英文业务名 `name` 和中文展示名 `label`（不加括号英文后缀，不含 `角色`/`上下文` 等元模型词）。

| `category`    | `kind` 可选值                                                                                      | 关键特有字段                                                                                                                                                             |
| ------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `context`     | `contract`、`pre_contract`、`domain`                                                               | 不含 `contextRef`                                                                                                                                                        |
| `participant` | `party`（组织/个人）、`thing`（标的物）                                                            | `thing` 必须带 `contextRef`；领域资源用 `access` 分别授权各操作                                                                                                          |
| `role`        | `party`、`domain`、`third_party`、`context`、`evidence`                                            | 必须带 `contextRef`；不可设置 `responsibleRoleRef`；`domain`/`third_party` 可声明 `capabilities` 操作契约                                                                |
| `evidence`    | `rfp`、`proposal`、`contract`、`fulfillment_request`、`fulfillment_confirmation`、`other_evidence` | `responsibleRoleRef`、`stage`、`fulfillmentAction`（仅请求）、`asyncAcceptance`、`callbackRoleRefs`、`delivery`（仅确认）、`entryPlacement`、`subjectMatter`、`roleRefs` |

### 角色能力契约（`capabilities`）与高阶语义

- **边界能力契约**：`role.domain` 与 `role.third_party` 可声明 `capabilities` 数组，每项包含操作名 `name`、`label`、`description`、`inputs`、`outputs`（至少一项），以及可选的 `errors`（`code`、`label`、`httpStatus: 409 | 422 | 502 | 503`、`retryable`）和 `idempotency`（`none` / `natural-key` / `idempotency-key`）。交付时会为第三方能力补齐未声明的可重试 `502`/`503` 响应；幂等模式省略或为 `none` 时，运行时会向能力提供方传入生成的幂等键。源模型不变。
- **离线演练中的业务状态变化**：能力操作可选填 `storyStateChanges`，每条绑定使用 `entityRef`（业务对象 UUID）、`field`（目标字段名）和同一次操作的三个不同输出名：`instanceIdOutput` 为该实例的 `id` 类型输出，`beforeOutput`、`afterOutput` 与目标字段同类型。通过凭证属性的 `capability-output` 绑定这三个输出，并在故事步骤的 `values` 提供能力观测样本。只有三项样本齐备且值发生变化时，桌面端才显示这一行；这是离线示例，不代表真实 HTTP 验收。
- **渠道入口**：唯一一条 `targetCardinality: { "min": 1, "max": 1 }` 的主要 `references` 边把入口挂到领域参与者详情下。`entryPlacement: "top_level"` 可保持顶层入口。多个或可重复的标的物使用顶层入口，实例 ID 放在请求体中。纯服务入口可声明 `subjectMatter: "service"`。
- **渠道协商与签约**。同一 `pre_contract` 内，后续 `rfp` 或 `proposal` 引用上一轮不同类型的凭证，引用不能成环。只有没有后续协商响应的终局 `proposal` 才能通过 `signs` 创建合同。`rfp` 即使处于最后一轮也不能签约。调用方在签约时按值提交约定条款。
- **异步受理与第三方回调**：仅 `fulfillment_request` 可设 `asyncAcceptance: true`（POST 返回 `202 Accepted`，后续由请求 GET 暴露 `ev:result` 供轮询）；`fulfillment_confirmation` 可通过 `callbackRoleRefs` 授权同一上下文内的 `role.third_party` 执行回调写入。

### 属性时间角色与来源约束

- **`timeRole`**：`rfp` / `proposal` / `fulfillment_request` 使用 `started_at`（`start`）与 `expired_at`（`deadline`）；`contract` 使用 `signed_at`（`occurrence`）；`fulfillment_confirmation` 使用 `confirmed_at`（`occurrence`）；`other_evidence` 使用 `created_at`（`occurrence`）。带 `timeRole` 的属性必须是 `valueType: "timestamp"` 且 `required: true, keyData: true`。
- **属性来源**：同一属性上 `source` 与 `derivedByRuleRef` 互斥。`source.kind` 支持以下三种值：
  - `fact` 表示本凭证形成的事实，限 `fulfillment_request`、`fulfillment_confirmation` 和 `other_evidence`。
  - `reference` 通过 `entityRef` 和 `attribute` 引用合同、领域参与方或另一张凭证的同类型属性。合同的 `source.entityRef` 不能指向渠道或渠道内的任何凭证。合同也不能通过 `references` 引用渠道凭证。
  - `capability-output` 通过 `roleRef`、`operation` 和 `output` 引用边界角色操作的同类型输出。凭证必须通过 `references` 或 `callbackRoleRefs` 关联该角色。

## 3. 关系（`relationships/*.json`）

| `kind`       | 用途                                                                                                   | 约束规则                                                                                                                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `references` | 凭证间、合同与标的、请求与确认、或跨合同间的业务引用                                                   | 支持 `flowKind`（`primary` / `breach_compensation` / `escalation`）和两端基数（`min` + `max: number \| "many"`）；若含 `terminalRemedyKind`（`lawsuit` / `arbitration` / `contract_termination`），`flowKind` 必须为 `escalation`。 |
| `signs`      | `pre_contract` 中的终局 `proposal` 签约创建合同上下文中的 `contract`                                   | 两端基数可选。`flowKind` 只能省略或设为 `primary`，不得声明 `terminalRemedyKind`。                                                                                                                                                  |
| `plays_role` | 参与方扮演参与方角色（`Party → role.party`）或确认凭证扮演跨合同凭证角色（`Evidence → role.evidence`） | 不允许设置两端基数；若声明 `flowKind`，必须为 `primary`。                                                                                                                                                                           |

同一参与方按情境承担不同职责，复用原 `Party`，不按页面或 API 拆身份。读者自己订阅时，可直接以本合同的读者角色担当买方。会员状态记在领域资源上，能单独开通、续期或核销的权益建成独立资源。`role.domain` 表示计算能力：有效期计算器的输出可以填凭证字段，但计算本身不会创建权益，也不算履约确认。

参与方承担当事方角色的 `plays_role` 可以用 `representativeRefs` 列出经办人。每项必须是不同于主体的参与方 UUID，不得重复。名单只授权该主体的这一项角色，不改变签约方，也不授予其他角色权限。省略或空数组表示没有代办授权。旧版严格校验器会拒绝含此字段的模型。

来自 `video-vip-membership` 的凭证角色扮演示例：

```json
{
  "type": "relationship",
  "id": "relation.confirmation.auto-debit-role.recharge-confirmation",
  "kind": "plays_role",
  "sourceRef": "89f27bf7-47a6-595b-b50a-8ece8b1cc9ed",
  "targetRef": "5a519521-61de-5f6d-8198-97ac3ef6ab99",
  "label": "自动代扣回执作为主协议当期的充值确认"
}
```

## 4. CEL 规则（`rules/*.json`）

`kind` 支持 `derivation`、`precondition`、`invariant`、`eligibility`、`completion`、`breach`。其中 `derivation` 类型必须提供 `target`（目标实体 UUID 与属性名），并通过 `bindings` 将 CEL 变量绑定到单个（`one`）或集合（`many`）实体。支持的 `resultType` 包括 `bool`、`int`、`uint`、`double`、`decimal`、`string`、`bytes`、`timestamp`、`duration`、`date`、`money`、`enum`、`id`、`list`、`map`、`dynamic`。

`trigger.event` 指定检查时机，`trigger.subjectRef` 指向的实体类型决定检查的是领域资源还是凭证。两者都支持 `before_write`（`precondition`）和 `on_write`（`invariant`）。凭证还支持以下规则：

- `eligibility` 在 `before_write` 检查资格。
- `completion` 和按实际确认判断的 `breach` 使用 `on_write`。`subjectRef` 指向履约确认，`requestRef` 指向它实际确认的履约请求。
- 要判断到期仍未确认的违约，用 `breach` 和 `on_deadline`，将 `subjectRef` 指向请求本身，不填 `requestRef`。

只有下表中的三类规则可以声明 `counterexamples`。每条反例填写 `id`、`title`，用 `storyId` 和 `atStepId` 指向已有的正向步骤。`inputs` 可覆盖输入，`expect` 只用于补充业务响应断言。

默认重放目标步骤之前的全部操作。指定 `basedOn` 时，验收只重放到所引步骤中最后执行的一步，再尝试目标操作。履约请求以指定凭证为依据，领域写入使用该时刻的聚合版本。例如，要验证未付定金时无法开工，`basedOn` 可以只引用签约步骤。

验收会重放前置步骤，并核对拒收请求的确实是指定规则。履约和领域聚合运行时都按 `rule.kind` 推导 HTTP 状态码和 `ProblemDetails.code`。编译器自动生成 `$.status`、`$.code`、`$.failedRuleRef`，禁止在 `expect` 中填写这三个键。

| `rule.kind`    | HTTP 状态码 | `ProblemDetails.code` |
| -------------- | ----------- | --------------------- |
| `eligibility`  | 422         | `guard.rejected`      |
| `precondition` | 409         | `guard.rejected`      |
| `invariant`    | 409         | `invariant.violated`  |

## 5. 故事（`stories/story--<slug>.json`） {#[object Object][n]}}

每个源文件保存一个 `type: "story"` 对象，必填 `id`、`title`、`inputs`（输入名到实体引用的映射，无输入写 `{}`）和 `scenes`。可选的 `provenance` 为 `simulation` 或 `record`，不能据此判定事实已核实或验收已通过。

例如 `.evidence/model/stories/story--choose-event.json`。将下例的 UUID 换成模型中的领域上下文、活动聚合根和访客角色；活动的 `access` 需允许公开列举（`list`）。

```json
{
  "type": "story",
  "id": "story.choose-event",
  "title": "选择活动",
  "provenance": "simulation",
  "inputs": {},
  "contextRef": "c4ba2d7b-cf05-58b9-95e4-d24365c36c34",
  "rootEntityRef": "ec0c4357-1083-445f-808f-028e19f63603",
  "scenes": [
    {
      "id": "browse",
      "title": "看看有哪些活动",
      "steps": [
        {
          "kind": "operation",
          "id": "open",
          "actorRef": "90195af2-63e5-4b79-b157-a23c011bf268",
          "activity": "查看公开活动列表",
          "objectRef": "ec0c4357-1083-445f-808f-028e19f63603",
          "operation": { "action": "read", "cardinality": "many" },
          "scope": "public"
        },
        { "kind": "narrative", "id": "think", "text": "小林想等朋友决定后再报名。" }
      ]
    }
  ]
}
```

- 故事 `id` 用 `DomainIdSchema`，以小写字母开头，用点或短横线分隔小写字母和数字组成的段。用完整 ID 引用，不用文件名或标题。实体引用用模型中实体的小写 UUID，不用业务键。
- 每个故事至少有一幕，每幕有唯一 `id`、`title` 和非空的 `steps`。幕和步骤 ID 符合 `^[a-z0-9][a-z0-9._-]*$`。步骤 ID 在整条故事内唯一，不能以 `input.` 开头。移动或改写同一步时保留 ID，以免反例和审阅引用失效。
- 一幕可混排 `narrative`（原话 `text`）、`operation`（对对象执行操作）和 `reference`（引用另一条故事）。叙述不会创建凭证或发起请求。只在复用时引用，例如 `{ "kind": "reference", "id": "outing", "storyRef": "story.choose-event", "bindings": {} }`。引用不能形成环。
- `bindings` 为被引用故事的各项输入绑定实例，如 `input.item` 或先前调用的 `publish#created`（调用步骤 ID 加被调步骤 ID）。只能绑定类型匹配的单实例输出，不能用列表。`overrides` 仅调整这次调用，修改共用步骤请编辑原故事。
- 故事的可选字段 `composition` 配置演练装配，不另设 ID。`rootStoryRef` 指定起点，`prerequisites` 可按执行顺序列出不重复的前置故事 ID。`prerequisiteBindings` 替换前置，`roleBindings` 指定履约委托。`NEEDS_REBIND` 表示要先修复绑定。
- `prerequisiteBindings[].targetRef` 选择根故事的前置键（优先 `alias`，否则用 `storyId`），也可用 `storyId#前置键` 选择深层前置。每项至少填写 `providerStoryId`、`stepId` 或 `instanceOverrides` 之一，分别用于切换提供方、调整截止步骤或配置演练。替换保留引用前缀；不能重复绑定同一目标或改写 `forkedFrom`。
- `roleBindings` 每项填写 `slotStepRef`、`providerStoryId`、`returnStepId` 和 `inputBindings`，将履行故事的入参绑定到前序事实。返回凭证必须通过 `plays_role` 扮演槽位角色；可用 `alias` 隔离重复调用。须绑定所有可达槽位，不绑定分叉点之后被截断的槽位。

用 `evidence story show <id> --json` 查看原故事和回放。按幕阅读不等于声明执行依赖；未绑定的片段不能单独导出为验收流。

## 6. 操作与领域资源 {#[object Object][n]}}

`kind: "operation"` 的步骤必填 `id`、`actorRef`、`activity`、`objectRef` 和 `operation`。`operation` 是对象，`action` 只有以下四种。由目标类型和参数决定执行语义，不把 `list`、`replace` 或 HTTP 方法写成动作。

| `operation`                                  | 含义                                                         |
| -------------------------------------------- | ------------------------------------------------------------ |
| `{ "action": "create" }`                     | 创建领域资源或凭证；创建子项用 `parentRef` 指向父实例。      |
| `{ "action": "read", "cardinality": "one" }` | 读取单项；改为 `many` 列举集合。                             |
| `{ "action": "update", "mode": "partial" }`  | 局部修改资源；改为 `full` 整体替换。两者都要填 `targetRef`。 |
| `{ "action": "delete" }`                     | 删除 `targetRef` 指向的资源，不传 `values`。                 |

- `contextRef` 和 `rootEntityRef` 可在故事或操作步骤中指定。领域资源必须能沿同域 `references` 唯一回溯到上下文 `rootRefs` 中的根。交易成交价保存在凭证中，外采服务由能力契约描述。
- `targetRef` 指向 `input.<名称>` 或先前仍有效的单实例步骤。`actorSlot` 默认 `primary`，`foreign` 表示另一主体。`asOf` 指定业务时点，`expect` 用 JSONPath 指定预期响应值。`values` 提供样本；参与方的 `immutable: true` 属性不进入请求体，凭证属性不使用此标记。
- 在参与方的 `access` 数组里逐项授权，未列出的操作默认不允许。例如 `{ operation: "update", scope: "own", roleRefs: [编辑角色 UUID] }` 不授予创建或读取权限。写操作为 `create`、`update`、`replace`、`delete`，`roleRefs` 必须列出本域的当事方角色。`own` 限于角色扮演方所属的聚合，`global` 仅用于无扮演方的角色。
- 参与方的授权写在 `access` 各项内。合同上的 `roleRefs` 用来指定签约方角色，不授予资源操作权限。
- 对于领域资源，`precondition` 用 `trigger.event: "before_write"` 比较 `previous` 与 `next`（创建时前者为 `null`，删除时后者为 `null`）。`invariant` 用 `trigger.event: "on_write"` 在提交前检查候选聚合树。两者的 `trigger.subjectRef` 都填写领域参与方 UUID。例如，绑定 `column` 后用 `column.status == 'published' ? size(column.chapters) >= 1 : true` 要求发布时至少有一章。现行验收编译器会捕获生成的 ID 和最新强 `ETag`，供后续写入使用。

## 7. 创建凭证与分支 {#[object Object][n]}}

创建凭证用 `operation: { action: "create" }`。`actorRef` 指向执行角色，`objectRef` 指向凭证或本地 `role.evidence` 槽位，`targetActorRef` 可指定接收角色。槽位须绑定提供方故事返回的凭证。用 `basedOn` 指明创建这份凭证所依据的上游凭证。凭证只能创建和查阅，不能更新或删除。

若回执承诺交付资源，在 `fulfillment_confirmation` 上声明 `delivery`，例如 `{ requestRef: 请求 UUID, resourceRef: 资格 UUID, requestUse: "order", resultUse: "right", sharedUses: ["beneficiary", "payment"] }`。跨故事调用用 `bindings` 传递具体实例：资格的创建、更新或替换步骤用 `uses.order` 指向原请求；回执的 `basedOn` 指向同一笔请求，`uses.right` 指向该写入结果。`sharedUses` 可选，核对写入与请求因果链中的同名事实或付款等依据。`invariantRefs` 可列出资格或回执的 `on_write` 不变量 ID，按各条规则的 `trigger.subjectRef` 区分检查对象。普通付款回调不必声明交付，后续查阅也无需再创建回执。

各操作的 `actorRef` 和 `deniedActorRefs` 都必须指向能发起该类调用的角色。领域读写和凭证查阅只用 `role.party`；出具履约确认还可用该确认在 `callbackRoleRefs` 中声明的本地 `role.third_party`。委托回调不改变凭证责任方。计算器、凭证槽和合同情境槽都不是调用者。

离线编排中，步骤若预期拒绝（例如 `expect: { "$.status": 403 }`），必须取得相符的实际拒绝结果才能继续。拒绝不会产生可引用的实例、删除已有资源或满足角色的凭证要求。HTTP 规则反例仍由 `counterexamples` 声明。

- `prerequisites` 填 `{ storyId, stepId?, alias? }`。锚点限制前置重放范围，别名隔离重复实例。用 `storyId#stepId` 或 `alias#stepId` 引用前置凭证。受委托故事在 `inputs` 声明所需凭证，在 `basedOn` 或 `pathParameters.stepRef` 中用 `input.<名称>` 引用它。`fixtures` 可预置演练所需的已有领域参与方；`cast` 等角色配置仍保留。
- `kind: "breach_branch"` 只能在同一合同内分叉。`forkedFrom.stepId` 指向履约请求，或有 `breach_compensation`、`escalation` 出边的凭证，不能指向角色槽位。可选的 `forkedFrom.asOf` 须处在父锚点与分支第一步之间（含边界，时钟平移后同样适用）。
- 同一实例重放到分叉点为止。要同时演练正常完成与违约，使用独立别名。跨合同补救用 `primary` 故事承接，在本地步骤的 `basedOn` 或 `pathParameters.stepRef` 引用各上游违约分支的可达凭证。
- 首份跨角色凭证只标志这一段履约流程开始。要同时描述试读、决定购买和收到回执等经历，可在同一幕中混排叙述与操作，不要伪造凭证充当普通叙述。页面测试要求另记在产品仓库。

### 查阅步骤 {#query-steps}

单条查询也可以通过所属对象的嵌套地址读取。此时用 `contextual_detail`，必须用 `targetRef` 指向已有目标实例，不同时指定 HAL 链接。匹配不到唯一的嵌套单项入口时不能交付。

单独查阅也写成故事中的操作。`action: "read"` 必须声明 `cardinality`。`one` 读取单项，默认 `readKind: "canonical_detail"`，通常用 `targetRef` 指向实例。显式写 `readKind: "canonical_detail"` 或 `"async_poll_result"` 时可省略 `targetRef`。`many` 列举集合，默认有 `parentRef` 时为 `contextual_collection`，否则为 `top_level_collection`。列表不是单实例输出。

领域资源在 `access` 中分别声明 `read` 和 `list`。`public` 不列角色；`own` 和 `authorized` 用 `roleRefs` 指定当事方角色。`authorized` 可用 CEL `condition` 限定范围，例如 `entitlement.reader == actor && entitlement.column == target.id && asOf < entitlement.expires`。`actor` 是可信主体 ID，`target` 是目标实例，`asOf` 是业务时点。声明 `entitlementTypeRef` 时必须用布尔条件核对 `entitlement`。故事中的查询不能扩大权限，可用 `expect: { "$.status": 403 }` 表示拒绝反例。

建模助手可用 EML `Change(resource, {access: [...]})` 替换已有资源的整组授权。先查现值，保留仍需的操作。用 `Change(receipt, {delivery: {request: order, resource: right, requestUse: "order", resultUse: "right"}})` 关联现有确认、申请和权益；这些变量指向已核对的对象。显式撤销整项用 `access: false` 或 `delivery: false`。预览影响并批准后，重新回放相关故事。

`scope` 必填，可为 `public`、`own` 或 `authorized`。`deniedActorRefs` 不得包含执行角色、不得重复，也不能用于公开查询；查询的 `entitlementRef` 只能用于 `authorized`，指向记录该权益的领域资源输入，不能用角色或付款凭证替代。`queryParams` 和 `halRel` 描述调用参数和链接关系，不授予权限。独立查阅可用 `origin: "authored" | "ai_derived"` 标记来源；标记本身不能证明授权或发布状态。参见[查阅与接口下线](./cli#查询与接口下线)和[接口边界](../concepts/model-to-api-binding)。

故事字段见 [`story.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/story.schema.json)。编译快照的 `stories` 保留原稿。查询索引和展开后的调用按需派生，不写入快照或源文件。

## 延伸阅读

- [`evidence-schema` 契约库](/libraries/evidence-schema) — TypeScript SDK 类型、两段式静态校验 API 与只读领域查询。
- [校验错误码与阶段门禁排查手册](/reference/diagnostics) — 按 `ValidationCode`、完备性阻断项与 CEL 追溯错误检索修复方法。
- [模块一：Schema 契约与工作区 IO](/architecture/schema-and-io) — 了解 Schema 层与工作区磁盘适配层的架构边界。
