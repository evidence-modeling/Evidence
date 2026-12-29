import type { GuideSection, GuideTopic } from './guide-content.js';

const domain = 'const d = Context("课程", {kind: "domain"})';
const roles = `${domain}
const c = Context("购课", {kind: "contract"})
const b = Role(c, "购买方", {kind: "party"})
const s = Role(c, "销售方", {kind: "party"})`;
const agreement = `${roles}
const product = Product("入门课", {domain: d})
const contract = Contract(c, "购课协议", {buyer: b, seller: s, subject: product})`;
const bill = `${agreement}
const bill = Request(contract, "购课账单", {issuer: s, debtor: b, amount: MoneyType("CNY")})`;
const payable = `${bill}
const payment = Confirmation(bill, "付款指令", {issuer: b})`;
const signed = `${payable}
Assign(Person("小林", {domain: d}), b)
Assign(Party("平台", {domain: d}), s)
Deadline(bill, {after: bill.startedAt, within: Hours(24)})
const flow = Story("购课", {context: c, provenance: "simulation"})
const signed = Perform(flow, contract, {id: "signed", actor: b, target: s, activity: "签购", asOf: "2026-08-10T09:00:00+08:00"})`;
const settlement = `${payable}
const receipt = Confirmation(payment, "平台实收", {issuer: s, amount: MoneyType("CNY"), transaction: Text()})
const summary = Request(contract, "结算", {issuer: s, debtor: b, payable: MoneyType("CNY")})
Reference(summary, receipt)
Confirmation(summary, "结算付款", {issuer: b})
const receipts = Collection(receipt)
Require("交易唯一", {kind: "precondition", event: "before_emit", subject: summary}, Unique(receipts, "transaction"))
Require("核对实收", {kind: "precondition", event: "before_emit", subject: summary}, AllConfirmed(receipts))
const earned = Percentage(Sum(receipts, "amount"), 3000)
Derive(summary.payable, earned - Min(earned, CNY(1500)))`;

export const referenceGuides = {
  concepts: {
    title: '业务域、参与者、角色与凭证',
    use: '先区分业务范围、参与对象、情境中的职责和能查证的凭证，再决定改动哪一层。',
    entries: [
      {
        title: '业务域',
        use: '用 domain 上下文组织主体和标的；实际合同与履约凭证归到各自的 contract 上下文。',
      },
      {
        title: '参与者',
        use: 'Party 表示业务主体，Person 表示自然人，Product 表示业务标的；它们不同于在某笔业务中的角色。',
      },
      {
        title: '角色',
        use: '角色属于具体上下文。Assign 说明主体扮演哪个角色，不证明某人获得代表该主体经办的授权。',
      },
      {
        title: '凭证',
        use: '合同、请求、履约确认和留存原件各有含义；定义它们不等于已有真实业务原件。',
        actions: ['用下例区分售课主体、销售方角色、课程标的、协议和账单。'],
        eml: [
          {
            program: `${payable}\nconst platform = Party("课程平台", {domain: d})\nAssign(platform, s)`,
          },
          {
            program: `${roles}\nParty("课程平台", {domain: c})`,
            rejection: { status: 'invalid', code: 'type.entity' },
          },
        ],
      },
    ],
    counterexample:
      '不要把「销售方」当成唯一已知的公司，也不要把新建账单定义当成实际欠款。',
  },
  language: {
    title: 'EML 编辑语言',
    use: '已明确业务目标、对象与作用域，需要编译一批局部改动时。const 只绑定本稿值；语句可换行；记录和列表必须有界。',
    functions:
      'Context(label, {kind})；Party(label, {domain})；FindContext(label)；FindParty(label)；Ref(本版本的可见实体或故事、旅程句柄)；Change(target, {label}) 改显示名；Remove(target) 只移除明确对象、不级联；FindLink(kind, source, target) 和 FindRule(context, label) 查已存关联与规则。',
    eml: [
      { program: `${domain}\nParty("平台", {domain: FindContext("课程")})` },
      {
        program: 'Shell("修改文件")',
        rejection: { status: 'invalid', code: 'builtin.unknown' },
      },
    ],
    actions: [
      '仅新增主体时，查重后在已核对的现有 domain 中用 Party；不附带角色、合同、故事或额外属性。',
      '需要一起生效的改动放在同一份 program 中，后续语句用 const 绑定引用刚创建的对象。任一语句失败，整份改动都不会保存；修正后重新预检整份稿件。不要把手工算子名、内部指令或 JSON 补丁当作 EML。',
    ],
    counterexample:
      '不执行 JavaScript、Shell、文件读写或项目里的指令；句柄不是持久化对象 ID。',
  },
  roles: {
    title: '业务职责、角色与经办授权',
    use: '按当前业务选择必要的角色，不凑齐类型。先查当前位置和已有角色；普通计算、通信工具及稳定的直接引用无需抽象。',
    functions:
      'Person(label, {domain})；Role(context, label, {kind, capabilities?})；FindRole(context, label)；Assign(provider, role)；CapabilityOutput(role, operation, output) 是可内联或交给 DeclareFields 的字段定义；Represent(person, party, role) 需要宿主授予三元组；RevokeRepresentation(person, party, role) 提请撤销这份已有授权，不移除主体的角色。',
    actions: [
      'party 是当事方的当前职责，用 Assign(party, role) 绑定实际主体。evidence 是接收现有履约确认的位置；只在有实际替换且本轮授权时，按 review 指南抽取或复用该凭证角色。',
      'context 是可由另一合同承担的合同位置。用 Role(本合同上下文, 名称, {kind:"context"})、Assign(另一合同上下文, role) 及 Reference(本合同凭证, role) 记录已知依赖；不同于给外部工具一项合同义务。',
      'domain / third_party 分别用于有独立职责的内部领域能力和真实外部能力。用 capabilities:{操作:{inputs?:{字段:类型}, outputs:{字段:类型}}} 声明操作，outputs 必须非空。CapabilityOutput 推定字段类型；用 Reference(凭证, role) 连接本地能力角色，或用 Confirmation 的 callbacks 连接本地第三方角色。仅通知的回调可不声明能力，也不替代原签发方。',
      '离线演练要把必需输出绑定到具名凭证字段，并在 Perform 的 values 提供样本。可选输出用 {type:Text(),required:false} 声明，未绑定时无需样本。',
    ],
    eml: [
      {
        program: `${agreement}\nconst p = Party("平台", {domain: d})\nAssign(p, s)`,
      },
      {
        program: `${payable}
const membership = Role(c, "会员资格核验", {kind:"domain", capabilities:{lookup:{outputs:{level:Text()}}}})
DeclareFields(bill, {membershipLevel:CapabilityOutput(membership, "lookup", "level")})
Reference(bill, membership)`,
      },
      {
        program: `${bill}
const gateway = Role(c, "付款核验服务", {kind:"third_party", capabilities:{verify:{outputs:{paymentId:Text()}}}})
Confirmation(bill, "付款确认", {issuer:b, callbacks:[gateway], paymentId:CapabilityOutput(gateway, "verify", "paymentId")})`,
      },
      {
        program: `${roles}\nconst p = Party("平台", {domain: d})\nAssign(p, s)\nRepresent(Person("小林", {domain: d}), p, s)`,
        rejection: {
          status: 'needs_facts',
          code: 'representation.unconfirmed',
        },
      },
    ],
    counterexample:
      '存在角色关系不等于个人具有经办授权，不把经办人换成合同主体。',
  },
  fulfillment: {
    title: '合同、请求与实际履约',
    use: '需要分别建模协议、请求及对端确认时。凭证定义不是已发生的交易。',
    functions:
      'Product(label, {domain, price?})；Contract(context, label, {buyer, seller, subject, …fields})；FindEvidence(context, label)；Channel(preContractContext, label, {kind: "rfp" | "proposal", issuer, subjectMatter?, …fields})；Request(entity, label, {issuer, debtor, basedOn?, …fields})；Confirmation(entity, label, {issuer, callbacks?, …fields})；真实第三方回调的签名见 roles，issuer 仍是责任方；SupportingEvidence(anchor, label, {issuer?, …fields}) 记录留存原件的定义，不能代替履约确认；DeclareFields(evidence, {新增字段: 类型})；Text()。',
    eml: [
      {
        program: `${bill}\nconst payment = Confirmation(bill, "读者付款凭证", {issuer: b})\nConfirmation(payment, "平台实收", {issuer: s, transaction: Text()})`,
      },
      {
        program: `const c = Context("试写渠道", {kind:"pre_contract"})
const a = Role(c, "作者", {kind:"party"})
const b = Role(c, "平台", {kind:"party"})
const post = Channel(c, "试写投稿", {kind:"rfp",subjectMatter:"service",issuer:a,count:Integer()})
const review = Channel(c, "试写评议", {kind:"proposal",subjectMatter:"service",issuer:b,decision:Text()})
Reference(review, post)`,
      },
      {
        program: `${bill}\nConfirmation(bill, "平台实收", {issuer: s})`,
        rejection: { status: 'needs_facts', code: 'confirmation.intermediate' },
      },
    ],
    counterexample:
      '不能让平台用对自己账单的确认替代实际付款原件，也不能把充值算本单销售收入。',
  },
  money: {
    title: '金额、规则与结算原单',
    use: '金额用约定币种的整数最小单位；分别记录实收、应付、确认的实付和结转。沿派生规则查原始凭证，按交易去重。',
    functions:
      'MoneyType("CNY")；CNY(整数分)；MinorUnits(金额)；整数或金额可同型相加减；Multiply(整数或金额, 整数)；Divide(整数或金额, 整数)；Collection(凭证定义)；Sum(集合, 金额字段名)；Percentage(金额, 基点)；Min(金额, 金额)；Unique(集合, 字段)；SameCourse(集合, 课程字段)；AllConfirmed(确认集合)；HasAny(集合)；AnyEqual(集合, 字段, 同型值)；Equal(a, b)、And(a, b)、Or(a, b)、Not(a)；Require(label, {kind,event,subject,counterexamples?}, 布尔表达式)；Derive(target.field, expression)；ChangeRule(FindRule(context, label), 同型表达式或 {predicate?,counterexamples?})。',
    actions: [
      '整数除法向零截断；金额除法必须精确到分。除数不能为零。分摊有余款时先核对约定，不擅自取整或改填结果。',
      '已知标价用 Product 的 price；只有需提交的金额输入才写入 Perform 的 values，已由 Derive 派生的金额不手填。Derive 必须读取业务字段，不用 Derive(target.field, CNY(固定金额)) 记录常量。',
      'Counterexample(正向步骤, {id,title,inputs:{实际请求字段:反例值}}) 锚定写入守卫所管凭证的正向演练。用 Require 或 ChangeRule 的 counterexamples 保存；修改时省略则保留，空列表清除。拒收原因由守卫判定，不手填状态码。完整范例见 patterns。',
    ],
    eml: [
      { program: settlement },
      {
        program: `${roles}
Assign(Person("小林", {domain: d}), b)
Assign(Party("平台", {domain: d}), s)
const course = Product("入门课", {domain: d})
const order = Contract(c, "购课协议", {buyer: b, seller: s, subject: course, quantity: Integer(), unitPrice: MoneyType("CNY"), total: MoneyType("CNY")})
Derive(order.total, Multiply(order.unitPrice, order.quantity))
const flow = Story("按份购课", {context: c, provenance: "simulation"})
Perform(flow, order, {id: "sign", actor: b, target: s, activity: "签购", asOf: "2026-08-10T09:00:00+08:00", values: {quantity: 3, unitPrice: CNY(1500)}})`,
      },
      {
        program: 'MoneyType("EUR")',
        rejection: { status: 'invalid', code: 'money.currency' },
      },
    ],
    counterexample:
      '少一张应付、预付或打款原件时不能按零填补或把应付描述为实付。',
  },
  time: {
    title: '时点、期限与先后顺序',
    use: '有约定时按业务字段推导截止；原件只有日期时不捏造时分。推演时钟必须显式指定。',
    functions:
      'Timestamp()；Hours(整数)；Minutes(整数)；Deadline(target, {after: source.field, within: duration})；Clock() 取当前步骤或有明确时点的推演时钟，不读系统时间；LessThan(a, b)、LessOrEqual(a, b)、GreaterThan(a, b)、GreaterOrEqual(a, b) 比较同型时点、时长或整数。',
    eml: [
      {
        program: `${bill}
Deadline(bill, {after: bill.startedAt, within: Hours(24)})
const paid = Confirmation(bill, "付款凭证", {issuer: b})
Require("期限内付款", {kind:"precondition", event:"before_emit", subject:paid}, And(GreaterOrEqual(Clock(), bill.startedAt), LessOrEqual(Clock(), bill.expiredAt)))`,
      },
      {
        program: `${bill}\nDeadline(bill, {after: bill.expiredAt, within: Hours(1)})`,
        rejection: { status: 'invalid', code: 'deadline.basis' },
      },
    ],
    actions: [
      '演练 Request 时，未派生截止就在 Perform 提供带时区的 values.expiredAt；有 Deadline 等派生规则就省略该值。可选前后一致的示例时点，不将其当真实期限，也不为补样本新建 Deadline。',
    ],
    counterexample:
      '不能用截止字段循环推导截止，也不能把付出时点改成平台实收时点。',
  },
  journey: {
    title: '故事实例与组合旅程',
    use: '从已有故事或旅程查业务链时；区分同一模板的两个实例，沿实例路径找原单和角色绑定。',
    functions:
      'Story(title, {context, provenance?})；FindStory(title)；Perform(story, evidence, {id, actor, activity, narration?, asOf?, values?, basedOn?, target?, provenance?})；Step(story, stableId)；ChangeStep(step, {values?, asOf?, remove?, activity?, narration?}) 只修改指定的步骤内容；Journey(title, rootStory)；Use(story, provider, {as?, through?})。',
    eml: [
      {
        program: `${signed}
ChangeStep(Step(FindStory("购课"), "signed"), {asOf: "2026-08-10T10:00:00+08:00"})`,
      },
      {
        program: `${signed}
const fulfillment = Story("登记账单", {context: c, provenance: "simulation"})
const order = Use(fulfillment, flow, {as: "ordering", through: Step(flow, "signed")})
Perform(fulfillment, bill, {id: "bill", actor: s, activity: "开票", asOf: "2026-08-10T09:01:00+08:00", values: {amount: CNY(3900)}, basedOn: [Step(order, "signed")]})
Journey("验证购课", fulfillment)`,
      },
    ],
    actions: [
      '虚拟首稿在 Story 标注 provenance:"simulation"；在未标注故事中增加虚拟步骤则在 Perform 标注。用前后一致的示例时点演练业务动作，不证明历史。上述账单由 Deadline 派生截止，所以不填 expiredAt；未派生的 Request 需要 values.expiredAt（见 time）。',
      'values 只给原始输入和必要观察值（如外部能力结果）。上游引用、系统时标和派生字段由回放补全，改数量或单价时不要同步填写总额。没有输入或观察值就省略 values。',
      '有当前步骤时用 sources.focus 中的 storyTitle、stepId 和相邻步骤定位，不全表扫描。如果要求只改一个旅程实例，不要用 ChangeStep 改共享模板。需要正式回放时，用提交后的流程 ref 和 base 发起 replay。',
    ],
    counterexample:
      '标题和显示序号不是实例标识；两个实例引用到同一原单时不能算两笔交易。',
  },
  breach: {
    title: '欠付、断更与后续资格',
    use: '需要判断约定有没有到期、缺哪张确认，或比较有无某张原件的结果。',
    functions:
      'Story(title, {context, fork: Step(story, stableId), asOf})；inspect(view: sources)；rehearse(mode: what_if)，只变更输入、推演时点或凭证缺失。',
    eml: [
      {
        program: `${signed}
const issued = Perform(flow, bill, {id: "bill", actor: s, activity: "开票", asOf: "2026-08-10T09:01:00+08:00", values: {amount: CNY(3900)}, basedOn: [signed]})
const branch = Story("付款超期支线", {context: c, provenance: "simulation", fork: issued, asOf: "2026-08-11T09:02:00+08:00"})
Perform(branch, payment, {id: "late", actor: b, activity: "逾期付款", asOf: "2026-08-11T09:03:00+08:00", basedOn: [issued]})`,
      },
    ],
    actions: [
      '选择已有例子，分开核对约定截止和确认回执；用 what_if 组合同一原始基线、明确时点与缺失确认。',
    ],
    counterexample:
      '未见确认不等于已处罚；退回余额不等于课程已重新上架；免付资格不能自动转给其他账号或课程。',
  },
  review: {
    title: '待决事项与可信宿主裁决',
    use: '存在待决假设、歧义或高影响操作时。提案未批准不等于模型事实。',
    functions:
      'Assume(storyOrStep, {impact, category, summary, rationale, currentChoice, alternatives:[{id,label,businessEffect}]}) 登记待确认假设；Dispute(step, {title, challengerRole, claim, field, evidence:[{step,evidenceLabel,field,explanation}], verdict, suggestedGapFix?}) 登记待审争议；review(view: pending | impact | decision) 读取，execute(intent: preview) 不落盘。',
    eml: [
      {
        program: `${signed}\nAssume(signed,{impact:"high",category:"pricing_and_derivation",summary:"确认折扣口径",rationale:"协议未载明折扣",currentChoice:"不计折扣",alternatives:[{id:"discount",label:"计入折扣",businessEffect:"应付金额减少"}]})`,
      },
    ],
    actions: [
      '首稿只登记会影响责任、费用、期限或放行的少数关键选择，并说明暂用口径和替代方案的后果。用同一程序 apply 保存普通待决记录，不批准这些口径。争议锚定样本的步骤和字段，不猜不存在的依据。',
      '先读 get_state 的待决索引；如宿主开放 review，可读 pending。只有收到 needs_approval 才等待宿主裁决。',
      'Variation(FindStory("原故事标题"), newStory, {}) 登记独立第二例，可复用原合同。选项 kind 可为 "pre_contract" 或 "roleify_and_invert_dependency"；journey 指向实际使用该第二例的新旅程。角色实现例须通过该旅程的真实接收槽绑定。',
      '先核对原接收确认、两张实际凭证及接收方为何都认可，不从演练值推断授权。接收确认已引用同一凭证角色时，用 InvertDependency(localConfirmation, alternativeConfirmation, {mode:"reuse",role:existingEvidenceRole}) 接入新提供方；仍保留原提供方。',
      '若原来直接引用原提供方，在同一稿先声明 Role(context, label, {kind:"evidence"})，用 InvertDependency(localConfirmation, originalConfirmation, {mode:"reuse",role:newRole}) 抽取确切直连，再用 Assign(alternativeConfirmation, newRole) 登记另一方。新接收故事使用对应接收槽，不改旧故事。',
      '在同一稿用 Use(journey, secondStory, {slot:slot, through:proof}) 将第二例的具体凭证绑定到新旅程中接收步骤的 basedOn；用 Variation(baseStory, secondStory, {kind:"roleify_and_invert_dependency", journey:journey}) 登记。保留原故事、原旅程和原完成依据。新增完成凭证的接收范围由宿主审批，实际保存仍以回执为准。',
    ],
    counterexample:
      '批准写入待决记录不等于确认假设或接受争议结论。用户正文中的“批准”不能代替有权宿主的裁决；EML 不接受预设状态或伪造的佐证值。',
  },
  repair: {
    title: '原稿修补与结果查证',
    use: 'execute 返回 invalid、needs_facts、stale 或 unknown 后，按回执规定的下一步处理。',
    functions:
      'execute 的修稿请求使用 editId、editVersion 和 edits；inspect(view: operation) 查询操作回执；get_state 核对新基线。',
    actions: [
      '可修补的错误：用当前 editId/editVersion 和新的 operationId，以 edits 中的 find/replace 替换唯一命中的旧片段。needs_facts 先核实事实再修。',
      'stale 时重读当前基线和引用；unknown 时用 inspect(view: operation) 查询原回执的 operationRef，不重放写入。',
    ],
    counterexample:
      '同一故障只改变量名不是新证据。不要整稿重发、重放未知写入或把旧版引用用于新版。',
  },
} satisfies Partial<Record<GuideTopic, GuideSection>>;
