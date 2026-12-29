import type { GuideDocuments } from './guide-content.js';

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
  'eml/language': {
    title: 'EML 语句、值与定位',
    kind: 'guide',
    text: `EML 是有界的建模语言，不是 JavaScript、Shell、文件操作、内部指令或 JSON 补丁。每行一条语句，用换行隔开，不加分号。const 只绑定本稿值，先声明再引用。记录的每个字段都写成 key: value，不支持 {key} 简写；签名中的 ? 仅表示可选参数，不写进源码。
Context(label, {kind: kind}) 的 kind 为 domain、contract 或 pre_contract。Party(label, {domain: domain}) 在业务域登记主体。FindContext(label)、FindParty(label) 定位已有对象；Ref("id") 仅接受本轮可见的实体、故事或旅程工具句柄，不接受模型内部 ID 或标题。规则用 FindRule(context, label)，已有关系用 FindLink(kind, source, target)。一起生效的修改放在同一个 program。`,
    related: [
      { path: 'eml/edit', when: '定向编辑已有对象及步骤' },
      { path: 'eml/roles', when: '添加角色、主体绑定或能力' },
      { path: 'diagnostics/syntax', when: '语句、字符或内置函数不可解析' },
      { path: 'diagnostics/references', when: '名称、字段或句柄无法定位' },
    ],
    eml: [
      { program: `${domain}\nParty("平台", {domain: FindContext("课程")})` },
      {
        program: 'Shell("修改文件")',
        rejection: { status: 'invalid', code: 'builtin.unknown' },
      },
    ],
  },
  'eml/roles': {
    title: '角色、能力与经办签名',
    kind: 'guide',
    text: `Person(label, {domain: domain})；Role(context, label, {kind: kind, capabilities?})；FindRole(context, label)；Assign(provider, role)。party 绑定实际当事方；evidence 接收能替代的现有履约确认；context 由另一合同情境承担，可用 Reference(evidence, role) 指向。Represent(person, party, role) 需宿主授予三元组；RevokeRepresentation(person, party, role) 只撤销该授权。
domain 或 third_party 用于真实且独立的领域能力或外部能力。用 capabilities:{操作:{inputs?:{字段:类型}, outputs:{字段:类型}}}，outputs 不可为空。CapabilityOutput(role, operation, output) 可内联或交给 DeclareFields；Reference 或 Confirmation 的 callbacks 连接本地角色。只通知的回调不必声明能力，也不替代签发方。离线演练给必需输出具名字段和 Perform 样本；{type:Text(),required:false} 可声明可选输出。`,
    related: [
      { path: 'concepts/roles', when: '先判断这是职责、经办授权还是通信方式' },
      { path: 'eml/fulfillment', when: '把能力字段或回调接到业务凭证' },
      { path: 'eml/review', when: '抽取或复用一种可替换的凭证角色' },
    ],
    eml: [
      {
        program: `${agreement}\nconst p = Party("平台", {domain: d})\nAssign(p, s)`,
      },
      {
        program: `${payable}\nconst platform = Party("课程平台", {domain: d})\nAssign(platform, s)`,
      },
      {
        program: `${roles}\nParty("课程平台", {domain: c})`,
        rejection: { status: 'invalid', code: 'type.entity' },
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
  },
  'eml/fulfillment': {
    title: '合同、渠道、请求和确认签名',
    kind: 'guide',
    text: `Product(label, {domain: domain, price?})；Contract(context, label, {buyer: buyer, seller: seller, subject: subject})；FindEvidence(context, label)。签约前用 Channel(preContractContext, label, {kind: "rfp", issuer: issuer})，kind 也可为 "proposal"；若明确给出 subjectMatter，只能写 "service"。
Request(entity, label, {issuer: issuer, debtor: debtor, basedOn?})；Confirmation(entity, label, {issuer: issuer, callbacks?})；外部回调不代替确认的责任方。SupportingEvidence(anchor, label, {issuer?}) 留存原件定义，不替代履约确认；省略 issuer 会沿用锚点责任方，无责任方时须明确给出。逐张核对凭证依据；卖方不能用对自己账单的确认替代买方付款。
创建凭证或用 DeclareFields 增补字段时，写稳定字段键与用户能辨认的业务名称，例如 DeclareFields(evidence, {batchNo: {type: Text(), label: "批次号"}})。label 用业务语言；meaning 可另写口径，省略时沿用 label。取值、规则和 Perform 的 values 仍用 batchNo 等字段键。type 也可用 CapabilityOutput(...)；旧写法 {batchNo: Text()} 仍可用，但显示名默认是字段键。`,
    related: [
      { path: 'patterns/procurement', when: '需要交货与验收样例' },
      { path: 'patterns/sales', when: '需要付款与实收样例' },
      { path: 'patterns/service', when: '需要合同前征询与服务交付样例' },
      { path: 'diagnostics/evidence', when: '签发方或中间确认缺失' },
    ],
    eml: [
      {
        program: `${bill}\nconst payment = Confirmation(bill, "读者付款凭证", {issuer: b})\nConfirmation(payment, "平台实收", {issuer: s, transaction: Text()})`,
      },
      {
        program: `const c = Context("试写渠道", {kind:"pre_contract"})
const a = Role(c, "作者", {kind:"party"})
const b = Role(c, "平台", {kind:"party"})
const post = Channel(c, "试写投稿", {kind:"rfp",subjectMatter:"service",issuer:a,count:{type:Integer(),label:"征集篇数"}})
const review = Channel(c, "试写评议", {kind:"proposal",subjectMatter:"service",issuer:b,decision:{type:Text(),label:"评议结论"}})
DeclareFields(review, {batchNo:{type:Text(),label:"批次号",meaning:"本次评议对应的征集批次"}})
Reference(review, post)`,
      },
      {
        program: `${bill}\nConfirmation(bill, "平台实收", {issuer: s})`,
        rejection: { status: 'needs_facts', code: 'confirmation.intermediate' },
      },
    ],
  },
  'eml/money': {
    title: '人民币最小单位与结算取数',
    kind: 'guide',
    text: `MoneyType("CNY") 声明金额字段，CNY(整数分) 构造金额，MinorUnits(金额) 取整数分。整数和金额可分别同型加减；Multiply(整数或金额, 整数) 与 Divide(整数或金额, 整数) 保留被运算值的类型。除数不可为零；整数除法向零截断，金额必须除尽到分。分摊有余款时先核对约定，不自行取整或改填结果。
标价写 Product 的 price；Perform 的 values 只写确属输入的金额，不手填派生总额。Derive 读取业务字段，不用常数公式代替记录。分别核对实收、应付、实付和结转，缺原件不能按零填补。
Collection(凭证定义) 取凭证集合；用 Sum(集合, 金额字段名)、Percentage(金额, 基点) 和 Min(金额, 金额) 组合结算。3000 基点是 30%。Unique(集合, 字段)、SameCourse(集合, 课程字段) 和 AllConfirmed(确认集合) 核对唯一性、归属和到齐，沿派生结果追查原件并按交易去重。`,
    related: [
      { path: 'eml/rules', when: '把结算式绑定到目标字段' },
      { path: 'patterns/sales', when: '区分应付、付款与实收原件' },
      { path: 'methods/local-edit', when: '追溯某个金额的派生来源' },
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
  },
  'eml/time': {
    title: '时点、时长与截止规则',
    kind: 'guide',
    text: `Timestamp() 声明时间字段；Hours(整数)、Minutes(整数) 构造时长；Deadline(target, {after: source.field, within: duration}) 从原件时点推截止。不要从截止字段循环推导截止。Clock() 取有明确时点的当前步骤或推演时钟，不读系统时间；LessThan、LessOrEqual、GreaterThan、GreaterOrEqual 比较同型时点、时长或整数。
演练使用带时区的 ISO 8601 时点；业务资料只有日期时不能猜实际时分。分别核对出账、付出和到账时间。若 Request 没有派生截止，新模拟步骤的 Perform 用 values.expiredAt 提供晚于开始时点的样本；有 Deadline 等派生规则就省略该值。不为补样本编造业务期限或新增 Deadline。`,
    related: [
      { path: 'eml/breach', when: '以明确截止比较逾期或断更' },
      { path: 'eml/journey', when: '为具体步骤设置演练时点' },
    ],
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
  },
  'eml/journey': {
    title: '故事、步骤与组合旅程',
    kind: 'guide',
    text: `Story(title, {context: context, provenance?})；FindStory(title)；Perform(story, evidence, {id: id, actor: actor, activity: activity, narration?, asOf?, values?, basedOn?, target?, provenance?})；Step(story, stableId)；Journey(title, rootStory)；Use(story, provider, {as?, through?})。basedOn 指向同笔交接中实际用到的上游步骤。
虚拟首稿在 Story 标注 provenance:"simulation"；向未标注的故事加虚拟步骤，则在 Perform 标注。新模拟步骤可选遵守约定、前后一致的样本时点。values 只填必要输入和外部观察值（例如能力输出）；无输入则省略。引用、系统时标和派生值由回放补全：下例账单有 Deadline，不填 expiredAt；改数量或单价也不手填总额。
模板不是旅程里的实例；用已核对的 storyTitle、stepId 与实例路径定位，不用显示序号当标识。只改一个实例时不要改共享模板。`,
    related: [
      { path: 'eml/edit', when: '定向修改这一步的样本或时点' },
      { path: 'eml/time', when: '分辨需要输入与由规则派生的截止' },
      { path: 'methods/rehearsal', when: '用流程 ref 正式回放或只读推演' },
      { path: 'patterns/repair-return', when: '需要一份模拟故事和完整凭证链' },
    ],
    eml: [
      {
        program: `${signed}
const fulfillment = Story("登记账单", {context: c, provenance: "simulation"})
const order = Use(fulfillment, flow, {as: "ordering", through: Step(flow, "signed")})
Perform(fulfillment, bill, {id: "bill", actor: s, activity: "开票", asOf: "2026-08-10T09:01:00+08:00", values: {amount: CNY(3900)}, basedOn: [Step(order, "signed")]})
Journey("验证购课", fulfillment)`,
      },
    ],
  },
  'eml/rules': {
    title: '守卫、派生和业务反例',
    kind: 'guide',
    text: `Require(label, {kind: "precondition", event: "before_emit", subject: evidence}, predicate) 声明凭证发出前的守卫，可另加 counterexamples。Equal(a,b)、And(a,b)、Or(a,b)、Not(a)、HasAny(collection) 和 AnyEqual(collection, field, value) 组合条件。Derive(target.field, expression) 写同型且有业务输入的派生，不读目标自身。ChangeRule(FindRule(context, label), expression) 修改已有规则，也可用 {predicate?, counterexamples?}。
Counterexample(step, {id: "short-return", title: "只返还一件不能结单", inputs: {returnedUnits: 1}}) 锚定守卫所管凭证的可通过步骤。替换可提交输入，由同一规则拒收，不手填失败码。修改规则时省略 counterexamples 则保留，空列表则清除。`,
    related: [
      { path: 'patterns/repair-return', when: '比较齐件正向演练和短返拒收' },
      { path: 'eml/money', when: '需要金额、比例、集合与结算算子' },
      { path: 'eml/time', when: '需要时间比较和截止签名' },
      { path: 'diagnostics/semantics', when: '规则类型、依赖或时钟不成立' },
    ],
  },
  'eml/breach': {
    title: '欠付、超期与故事支线',
    kind: 'guide',
    text: `Story(title, {context: context, fork: Step(story, stableId), asOf: asOf}) 以确切步骤建立支线，保留原交接依据。只问有无凭证或指定时点的结果时，用 rehearse 的 what_if，不写新故事。
分开核对约定截止与确认回执。未见确认不等于已处罚；退回余额不等于课程已重新上架；免付资格不自动转给其他账号或课程。`,
    related: [
      { path: 'eml/time', when: '核对推演时钟和截止字段' },
      { path: 'methods/rehearsal', when: '只读比较有无凭证或超期差异' },
    ],
    eml: [
      {
        program: `${signed}
const issued = Perform(flow, bill, {id: "bill", actor: s, activity: "开票", asOf: "2026-08-10T09:01:00+08:00", values: {amount: CNY(3900)}, basedOn: [signed]})
const branch = Story("付款超期支线", {context: c, provenance: "simulation", fork: issued, asOf: "2026-08-11T09:02:00+08:00"})
Perform(branch, payment, {id: "late", actor: b, activity: "逾期付款", asOf: "2026-08-11T09:03:00+08:00", basedOn: [issued]})`,
      },
    ],
  },
  'eml/review': {
    title: '假设、争议与第二例的 EML 签名',
    kind: 'guide',
    text: `Assume(storyOrStep, options) 登记待确认假设。options 包含 impact、category、summary、rationale、currentChoice 和 alternatives（每项有 id、label、businessEffect）。Dispute(step, options) 登记待审争议，options 包含 title、challengerRole、claim、field、evidence（每项有 step、evidenceLabel、field、explanation）、verdict 和可选的 suggestedGapFix。补证沿用原 claim、目标步骤与字段，只提交可核实的新证据。不能在 EML 预设批准状态或伪造原件字段；保存待决记录不等于确认口径。
Variation(baseStory, secondStory, {}) 关联独立第二例；kind 可为 "pre_contract" 或 "roleify_and_invert_dependency"，后者需在实际使用第二例的新旅程绑定接收槽。若接收确认已引用凭证角色，用 InvertDependency(localConfirmation, alternativeConfirmation, {mode:"reuse",role:existingEvidenceRole}) 接入新提供方。原来为确切直连时，先声明 kind:"evidence" 的新角色，用 InvertDependency(localConfirmation, originalConfirmation, {mode:"reuse",role:newRole}) 抽取，再 Assign(alternativeConfirmation, newRole)。新旅程用 Use(journey, secondStory, {slot:slot, through:proof}) 绑定具体凭证，再登记 Variation(baseStory, secondStory, {kind:"roleify_and_invert_dependency", journey:journey})。保留旧故事和原依据；扩大认可范围由宿主审批。`,
    related: [
      { path: 'methods/review', when: '确认本轮审阅能否改样本、口径或证据' },
      { path: 'methods/alternative', when: '判断是否有真实第二种做法' },
      {
        path: 'patterns/repair-return',
        when: '查看待决假设和字段争议的完整示例',
      },
    ],
    eml: [
      {
        program: `${signed}\nAssume(signed,{impact:"high",category:"pricing_and_derivation",summary:"确认折扣口径",rationale:"协议未载明折扣",currentChoice:"不计折扣",alternatives:[{id:"discount",label:"计入折扣",businessEffect:"应付金额减少"}]})`,
      },
    ],
  },
  'eml/edit': {
    title: '改动已有对象、规则或单个步骤',
    kind: 'guide',
    text: `Change(target, {label: label}) 改显示名，Remove(target) 只移除明确对象、不级联。目标用已核对的确切名称或本轮句柄定位。用 Ref("id") 定位已有领域，id 替换成实际领域句柄；确需新领域才用 Context(label, {kind:"domain"})。
ChangeStep(Step(FindStory("故事标题"), "稳定步骤 ID"), {values?, asOf?, remove?, activity?, narration?}) 只修改指定步骤；例如 {values:{returnedUnits: 2}} 只改返还数量，不重写其他值。规则先按归属与名称用 FindRule 定位，再 ChangeRule；公式修订不是改样本。execute 的源码补丁是修退回的稿件，不是更改已保存模型的 JSON 补丁。`,
    related: [
      { path: 'methods/local-edit', when: '核对选区、实例或原件字段' },
      { path: 'eml/rules', when: '需要 ChangeRule 或 Derive 签名' },
      { path: 'diagnostics/repair', when: '修补尚未通过检查的程序' },
    ],
    eml: [
      {
        program: `${signed}\nChangeStep(Step(FindStory("购课"), "signed"), {asOf: "2026-08-10T10:00:00+08:00"})`,
      },
    ],
  },
} satisfies GuideDocuments<'eml'>;
