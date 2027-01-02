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
const bill = Request(contract, "购课账单", {responsible: s, debtor: b, amount: MoneyType("CNY")})`;
const payable = `${bill}
const payment = Confirmation(bill, "付款指令", {responsible: b})`;
const signed = `${payable}
Assign(Person("小林", {domain: d}), b)
Assign(Party("平台", {domain: d}), s)
Deadline(bill, {after: bill.startedAt, within: Hours(24)})
const flow = Story("购课", {context: c, provenance: "simulation"})
const signed = Create(flow, contract, {id: "signed", actor: b, target: s, activity: "签购", asOf: "2026-08-10T09:00:00+08:00"})`;
const settlement = `${payable}
const receipt = Confirmation(payment, "平台实收", {responsible:s, amount:{type:MoneyType("CNY"),label:"实收金额"}, transaction:{type:Text(),label:"交易号"}, course:{type:Text(),label:"课程编号"}})
const editorial = Context("课程创作", {kind:"contract"})
const platform = Role(editorial, "约稿平台", {kind:"party"})
const author = Role(editorial, "授课老师", {kind:"party"})
const terms = Contract(editorial, "创作协议", {buyer:platform, seller:author, subject:product, course:{type:Text(),label:"课程编号"}, basisPoints:{type:Integer(),label:"协议分成比例（基点）"}})
const summary = Request(terms, "分成结算", {responsible:author, debtor:platform, payable:{type:MoneyType("CNY"),label:"应付分成"}})
Confirmation(summary, "结算付款", {responsible:platform, paid:{type:MoneyType("CNY"),label:"实付分成"}})
const receipts = Collection(receipt)
Require("交易唯一", {kind: "precondition", event: "before_write", subject: summary}, Unique(receipts, "transaction"))
Require("同课实收", {kind:"precondition",event:"before_write",subject:summary}, SameCourse(receipts, terms.course))
Require("核对实收", {kind: "precondition", event: "before_write", subject: summary}, AllConfirmed(receipts))
Derive(summary.payable, Percentage(Sum(receipts, "amount"), terms.basisPoints))`;

export const referenceGuides = {
  'eml/language': {
    title: 'EML 语句、值与定位',
    kind: 'guide',
    text: `EML 是有界的建模语言，不是 JavaScript、Shell、文件操作、内部指令或 JSON 补丁。每行一条语句，用换行隔开，不加分号。const 只绑定本稿值，先声明再引用。记录的每个字段都写成 key: value，不支持 {key} 简写；签名中的 ? 仅表示可选参数，不写进源码。
Context(label, {kind: kind}) 的 kind 为 domain、contract 或 pre_contract。Party(label, {domain: domain}) 在业务域登记主体。FindContext(label)、FindParty(label) 定位已有对象；Ref("id") 仅接受本轮可见的实体、故事或装配工具句柄，不接受模型内部 ID 或标题。规则用 FindRule(context, label)，已有关系用 FindLink(kind, source, target)。一起生效的修改放在同一个 program。`,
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
    text: `Party(label, {domain: domain}) 或 Person(label, {domain: domain}) 登记主体。已有主体用 FindParty(label)；同一份稿件用原变量。Role(context, label, {kind: kind, capabilities?}) 声明角色，FindRole(context, label) 定位已有角色。Assign(provider, role) 用同一主体分别承担不同情境的 party 角色，不把一个角色指派给另一个 party 角色。读者就是买方时，合同的 buyer 直接填本合同的读者角色。Represent(person, party, role) 需宿主授予三元组；RevokeRepresentation(person, party, role) 只撤销该授权。
业务域中的角色只用 party。合同或签约前情境中，evidence 接收可替换的履约确认；context 由另一合同情境承担。domain 是领域计算能力，third_party 是外部能力，都不能填入 Resource.roles。用 capabilities:{操作:{inputs?:{字段:类型}, outputs:{字段:类型}}}，outputs 不可为空。用 Reference(凭证, 能力角色) 关联，CapabilityOutput(role, operation, output) 可内联到凭证字段或交给 DeclareFields。离线演练给必需输出具名字段和 Create 样本；{type:Text(),required:false} 可声明可选输出。
Confirmation 的 responsible 仍是本合同当事方。只有 callbacks 中明确委托的本地 third_party 才可代为执行这张确认的 Create；只通知的回调不必声明能力。`,
    related: [
      { path: 'concepts/roles', when: '先判断这是职责、经办授权还是通信方式' },
      { path: 'eml/fulfillment', when: '把能力字段或回调接到业务凭证' },
      { path: 'eml/review', when: '抽取或复用一种可替换的凭证角色' },
    ],
    eml: [
      {
        program: `${domain}
const lin = Person("小林", {domain:d})
const visitor = Role(d, "访客", {kind:"party"})
Assign(lin, visitor)
const c = Context("订阅", {kind:"contract"})
const reader = Role(c, "读者", {kind:"party"})
const seller = Role(c, "出版方", {kind:"party"})
Assign(lin, reader)
Assign(Party("出版社", {domain:d}), seller)
Contract(c, "订阅协议", {buyer:reader, seller:seller, subject:Product("专栏", {domain:d})})`,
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
Confirmation(bill, "付款确认", {responsible:b, callbacks:[gateway], paymentId:CapabilityOutput(gateway, "verify", "paymentId")})`,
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
    text: `Product(label, {domain: domain, price?})；Contract(context, label, {buyer: buyer, seller: seller, subject: subject})；FindEvidence(context, label)。价格归属见 patterns/pricing。签约前用 Channel(preContractContext, label, {kind: "rfp", responsible: party}) 表达征询，主动或响应方案用 "proposal"。商品渠道入口用 Reference(offer, product) 或 Reference(inquiry, product)；仅响应时用 Reference(offer, inquiry) 并在 Create 的 basedOn 指向该次征询。Channel 不接受 subject。服务入口写 subjectMatter:"service"。下例的征询和报价时长仅适用于示例，必须分别按原文取值。
Request(entity, label, {responsible: party, debtor: debtor, basedOn?})；Confirmation(entity, label, {responsible: party, callbacks?, delivery?})；外部回调不代替确认的责任方。SupportingEvidence(anchor, label, {responsible?}) 留存原件定义，不替代履约确认；省略 responsible 会沿用锚点责任方，无责任方时须明确给出。卖方账单 → 买方付款 Confirmation(bill,...) → 卖方实收 Confirmation(payment,...)。不能由卖方对自己的账单直接确认。再申请开通时 Request 的 basedOn 是实收定义本身，不是数组；对应 Create 的 basedOn 列出签约和实收步骤。跨幕确认用 basedOn:["input.request"] 及 uses:{access:"input.access"}，分别绑定原请求和生效记录。 若承诺交付资源，声明 delivery:{resource:right,requestUse:"request",resultUse:"access",sharedUses?:["beneficiary"],invariantRefs?:["rule.match"]}。写入的 uses.request 与确认的 basedOn 对应同一笔请求，uses.access 指向本次写入结果；普通付款回调不必声明交付。
创建凭证或用 DeclareFields 增补字段时，写稳定字段键与用户能辨认的业务名称，例如 DeclareFields(evidence, {batchNo: {type: Text(), label: "批次号"}})。label 用业务语言；meaning 可另写口径，省略时沿用 label。取值、规则和 Create 的 values 仍用 batchNo 等字段键。type 也可用 CapabilityOutput(...)；旧写法 {batchNo: Text()} 仍可用，但显示名默认是字段键。`,
    related: [
      { path: 'patterns/pricing', when: '需要没有前置征询的主动报价样例' },
      { path: 'patterns/procurement', when: '需要交货与验收样例' },
      { path: 'patterns/sales', when: '需要付款与实收样例' },
      { path: 'patterns/service', when: '需要合同前征询与服务交付样例' },
      { path: 'diagnostics/evidence', when: '责任方或中间确认缺失' },
    ],
    eml: [
      {
        program: `${bill}\nconst payment = Confirmation(bill, "读者付款凭证", {responsible: b})\nConfirmation(payment, "平台实收", {responsible: s, transaction: Text()})`,
      },
      {
        program: `const d = Context("物料采购", {kind:"domain"})
const item = Product("包装箱", {domain:d})
const c = Context("包装箱报价", {kind:"pre_contract"})
const buyer = Role(c, "采购方", {kind:"party"})
const supplier = Role(c, "供应方", {kind:"party"})
Assign(Party("示例采购公司", {domain:d}), buyer)
Assign(Party("示例包装厂", {domain:d}), supplier)
const inquiry = Channel(c, "询价单", {kind:"rfp",responsible:buyer,quantity:Integer()})
Reference(inquiry, item)
const offer = Channel(c, "报价单", {kind:"proposal",responsible:supplier,unitPrice:MoneyType("CNY")})
Reference(offer, inquiry)
Derive(inquiry.expiredAt, inquiry.startedAt + Hours(48))
Derive(offer.expiredAt, offer.startedAt + Hours(12))
const quotes = Story("征询与报价", {context:c,provenance:"simulation"})
const asked = Create(quotes, inquiry, {id:"ask",actor:buyer,activity:"征询",asOf:"2026-09-01T08:00:00Z",values:{quantity:20}})
Create(quotes, offer, {id:"answer",actor:supplier,activity:"报价",asOf:"2026-09-01T10:00:00Z",values:{unitPrice:CNY(300)},basedOn:[asked]})
const b = Story("采购方询价", {provenance:"simulation"})
Call(b, quotes, {id:"quote"})`,
      },
      {
        program: `const c = Context("试写渠道", {kind:"pre_contract"})
const a = Role(c, "作者", {kind:"party"})
const b = Role(c, "平台", {kind:"party"})
const post = Channel(c, "撰稿服务征询", {kind:"rfp",subjectMatter:"service",responsible:b,count:{type:Integer(),label:"征集篇数"}})
const review = Channel(c, "作者撰稿报价", {kind:"proposal",subjectMatter:"service",responsible:a,price:MoneyType("CNY")})
DeclareFields(review, {batchNo:{type:Text(),label:"批次号",meaning:"本次报价对应的征集批次"}})
Reference(review, post)`,
      },
      {
        program: `${bill}\nConfirmation(bill, "平台实收", {responsible: s})`,
        rejection: { status: 'needs_facts', code: 'confirmation.intermediate' },
      },
    ],
  },
  'eml/money': {
    title: '人民币最小单位与结算取数',
    kind: 'guide',
    text: `MoneyType("CNY") 声明金额字段，CNY(整数分) 构造金额，MinorUnits(金额) 取整数分。整数和金额可分别同型加减；Multiply(整数或金额, 整数) 与 Divide(整数或金额, 整数) 保留被运算值的类型。除数不可为零；整数除法向零截断，金额必须除尽到分。分摊有余款时先核对约定，不自行取整或改填结果。
先按 patterns/pricing 核对金额来源。Create 的 values 只写确属输入的金额，不手填派生总额。Derive 读取业务字段，不用常数公式代替记录。分别核对实收、应付、实付和结转，缺原件不能按零填补。
Collection(凭证定义) 取凭证集合；用 Sum(集合, 金额字段名)、Percentage(金额, 基点) 和 Min(金额, 金额) 组合结算。3000 基点是 30%。Unique(集合, 字段)、SameCourse(集合, 课程字段) 和 AllConfirmed(确认集合) 核对唯一性、归属和到齐，沿派生结果追查原件并按交易去重。`,
    related: [
      { path: 'patterns/pricing', when: '区分标的参考价、报价与签约成交价' },
      { path: 'eml/rules', when: '把结算式绑定到目标字段' },
      { path: 'patterns/sales', when: '区分应付、付款与实收原件' },
      { path: 'methods/four-color', when: '核对所有上游输入和终点' },
      { path: 'methods/local-edit', when: '追溯某个金额的派生来源' },
    ],
    eml: [
      { program: settlement },
      {
        program: `${roles}
Assign(Person("小林", {domain: d}), b)
Assign(Party("平台", {domain: d}), s)
const course = Product("入门课", {domain: d})
const order = Contract(c, "购课协议", {buyer: b, seller: s, subject: course, quantity: {type:Integer(), label:"份数"}, unitPrice: {type:MoneyType("CNY"), label:"成交单价"}, total: {type:MoneyType("CNY"), label:"订单总额"}})
Derive(order.total, Multiply(order.unitPrice, order.quantity))
const bill = Request(order, "购课账单", {responsible:s, debtor:b, due:{type:MoneyType("CNY"), label:"应付金额"}})
Derive(bill.due, order.total)
const payment = Confirmation(bill, "付款凭证", {responsible:b, paid:{type:MoneyType("CNY"), label:"实付金额"}})
const flow = Story("按份购课", {context: c, provenance: "simulation"})
const signed = Create(flow, order, {id: "sign", actor: b, target: s, activity: "签购", asOf: "2026-08-10T09:00:00+08:00", values: {quantity: 3, unitPrice: CNY(1500)}})
const billed = Create(flow, bill, {id:"bill", actor:s, target:b, activity:"按订单出账", asOf:"2026-08-10T09:01:00+08:00", basedOn:[signed], values:{expiredAt:"2026-08-11T09:01:00+08:00"}})
Create(flow, payment, {id:"pay", actor:b, target:s, activity:"支付课款", asOf:"2026-08-10T09:05:00+08:00", basedOn:[billed], values:{paid:CNY(4500)}})
Assume(billed,{impact:"high",category:"pricing_and_derivation",summary:"暂按订单全额出账",rationale:"尚未明确是否分期",currentChoice:"本例一次付清",alternatives:[{id:"installments",label:"分期付款",businessEffect:"本期只需支付首期金额"}]})`,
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
    text: `Timestamp() 声明时间字段；Hours(整数)、Minutes(整数) 构造时长；Deadline(target, {after: source.field, within: duration}) 只对履约请求生效。征询和报价有明确有效期时分别写 Derive(offer.expiredAt, offer.startedAt + Hours(48)) 这样的规则，引用各自发出时点，时长按原文；没有约定不能添加。不要从截止字段循环推导截止。Clock() 取有明确时点的当前步骤或推演时钟，不读系统时间；LessThan、LessOrEqual、GreaterThan、GreaterOrEqual 比较同型时点、时长或整数。
演练使用带时区的 ISO 8601 时点；业务资料只有日期时不能猜实际时分。分别核对出账、付出和到账时间。若 Request 没有派生截止，新模拟步骤的 Create 用 values.expiredAt 提供晚于开始时点的样本；有 Deadline 等派生规则就省略该值。不为补样本编造业务期限或新增 Deadline。`,
    related: [
      { path: 'eml/breach', when: '以明确截止比较逾期或断更' },
      { path: 'eml/assembly', when: '为具体步骤设置演练时点' },
    ],
    eml: [
      {
        program: `${bill}
Deadline(bill, {after: bill.startedAt, within: Hours(24)})
const paid = Confirmation(bill, "付款凭证", {responsible: b})
Require("期限内付款", {kind:"precondition", event:"before_write", subject:paid}, And(GreaterOrEqual(Clock(), bill.startedAt), LessOrEqual(Clock(), bill.expiredAt)))`,
      },
      {
        program: `${bill}\nDeadline(bill, {after: bill.expiredAt, within: Hours(1)})`,
        rejection: { status: 'invalid', code: 'deadline.basis' },
      },
    ],
  },
  'eml/scenes': {
    title: '按场景编排叙述、故事调用和对象操作',
    kind: 'guide',
    text: `Story(title, {context?, root?, provenance:"simulation", inputs?}) 记录一段经历。直接在同一故事中按时间写叙述、操作和调用，不按资源或凭证拆成不同种类的故事。只有需要复用或单独演练时，才用 Call(story, otherStory, {id, bindings?}) 引用另一故事。Narrate(story, {id, text}) 保留非系统行为或尚不明确的原话，不充当凭证。各步骤可用 sectionId 和 title 分幕，同一幕连续书写并共用标题。
步骤 id 在故事内唯一；幕和步骤的 id 以小写字母或数字开头，后续只用小写字母、数字、点、横线或下划线，如 "read_column"。inputs、uses 和 bindings 的键用小写下划线。续编先 inspect detail 查稳定 id，再用 FindStory(title) 或当前工具 Ref。可用 Input(story,"item",resource) 补充输入。新步骤用新 id。Narrate 和 Call 可用相同 id 补全原步骤；把叙述落实为调用时沿用原 id。修改已有操作用 ChangeStep，不重复创建。
领域：Resource(label, {domain, parent?, access?, fields?}) 创建资源定义，parent 指同域父资源；access 按操作逐项授权，如 [{operation:"create",scope:"global",roles:[operator]},{operation:"read",scope:"authorized",roles:[reader],entitlement:right,condition:"entitlement.reader == actor && entitlement.column == target.id && asOf < entitlement.expires"}]。写用 own 或 global，读和列表用 public（不列角色）、own 或 authorized；actor 是主体 ID。省略操作即不授权。简写 roles 只授予四项写权限，不可和 access 混用。独立资源的领域写角色直接作为 actor，不要 Assign(platform, operator)；合同角色仍按真实身份绑定。若绑定，只能由聚合根或根唯一必需的本地 Party 担任；不要把合同卖方直接指派为另一独立资源的所有者。用 context 指定业务范围，root 指向资源聚合根。跨范围时在操作中指定相应 context 和 root。
操作：Create、Read、Update、Delete 都用 (story, object, {id, actor, activity, asOf?, ...})。Create 创建资源或凭证，类型由 object 决定；凭证只能创建或查阅，创建参数见 eml/assembly。创建子项用 parent；Update 和 Delete 用 target 指明实例。Update 的 mode:"partial"（默认）只改指定字段，mode:"full" 替换整条记录。写操作可用 uses，除删除外可填 values；已有资源用输入，不虚构创建步骤。
交接：操作结果与证明结果的凭证分开写。inputs:{item:resource} 声明所需类型，target:"input.item" 指该实例；本故事内可直接引用先前步骤。Call 的 bindings:{item:"input.item"} 连接故事输入，或 {item:"publish#created"} 引用前一次调用的输出。uses:{item:"input.item"} 说明实际使用的资源，basedOn 只引用有依据的凭证。不要把先后顺序当成强制前置。
补入真实的前幕来源后，将所有使用同一实例的幕改绑到该输出。最后一处外部引用改绑后，原输入自动移除，不要重建故事。创建资源时核对必填字段：同名 uses 取上游实例标识，其余独立输入填 values。缺演练样本时指出具体字段，不猜读者身份，不把草稿保存或单步通过当成全程通过。
查询：Read(story, object, {id, actor, activity, scope, cardinality?, entitlement?, deniedActors?, queryParams?, asOf?})。cardinality:"one"（默认）用 target 读详情，"many" 读集合，可用 parent 指定范围。只有 authorized 时可用 entitlement 指向领域权益输入（如 "input.membership"），不能填角色或付款凭证。scope 只按事实用 public、own、authorized，public 不可列拒绝者。查询的 actor 和 deniedActors 都用当事方角色，不用计算器。无完整实例的查询设计不能当成已验收。不要补技术性查询或猜访问权。`,
    related: [
      {
        path: 'patterns/subscription',
        when: '用实收开通权益，再出具回执的跨幕样例',
      },
      { path: 'eml/assembly', when: '凭证的创建、引用和分支' },
      { path: 'eml/roles', when: '核对主体及权限' },
      { path: 'methods/first-draft', when: '选择原文支持的最小主线' },
    ],
    eml: [
      {
        program: `const story = Story("讨论出行安排", {provenance:"simulation"})
Narrate(story, {id:"talk", text:"两人商量了出行日期，尚未决定是否参加。"})`,
      },
      {
        program: `const d = Context("活动目录", {kind:"domain"})
const visitor = Role(d, "访客", {kind:"party"})
const event = Resource("活动", {domain:d, access:[{operation:"list",scope:"public"}],fields:{name:{type:Text(),label:"活动名称"}}})
const story = Story("选择活动", {context:d, root:event, provenance:"simulation"})
Read(story, event, {id:"open", actor:visitor, activity:"查看公开活动列表", cardinality:"many", scope:"public"})

Narrate(story, {id:"think", text:"小林想等朋友决定后再报名。"})`,
      },
      {
        program: `const d = Context("课程目录", {kind:"domain"})
const editor = Role(d, "编辑", {kind:"party"})
const course = Resource("课程草稿", {domain:d, roles:[editor], fields:{name:Text(), summary:Text()}})
const edits = Story("修订并撤回课程草稿", {context:d, root:course, provenance:"simulation"})
const draft = Create(edits, course, {id:"draft", actor:editor, activity:"新建草稿", values:{name:"入门",summary:"试用版"}})
const revised = Update(edits, course, {id:"revise", actor:editor, activity:"只改标题", target:draft, mode:"partial", values:{name:"课程入门"}})
const finalCopy = Update(edits, course, {id:"rewrite", actor:editor, activity:"重写草稿", target:revised, mode:"full", values:{name:"课程入门",summary:"修订版"}})
Delete(edits, course, {id:"withdraw", actor:editor, activity:"删除草稿", target:finalCopy})`,
      },
    ],
  },
  'eml/assembly': {
    title: '履约步骤、单据依据与跨合同装配',
    kind: 'guide',
    text: `普通分幕用 eml/scenes。Story(title, {context, provenance:"simulation", inputs?})；FindStory(title)；Create(story, evidence, {id, actor, activity, narration?, asOf?, values?, basedOn?, uses?, target?, provenance?})；Step(story, stableId)。Use(story, provider, {as?, through?}) 引用前置实例。basedOn 指向同笔交接实际用到的上游步骤，不指向先发生的浏览。
新建模拟故事（含支线）标注 provenance:"simulation"。真实记录由宿主建立，有原件和实际时点才用 FindStory 或 Ref 续写；给已有未标注故事追加模拟凭证，只在该步 Create 标注 provenance:"simulation"。新模拟步骤可选遵守约定、前后一致的样本时点。values 只填必要输入和外部观察值（例如能力输出）；无输入则省略。引用、系统时标和派生值由回放补全：下例账单有 Deadline，不填 expiredAt；改数量或单价也不手填总额。
按时间线复用另一故事用 Call；按根故事装配前置实例或替换提供方用 Story(title, {rootStory:root})，已有装配用 FindStory(title)。Use(assembly, provider, {at, through?, overrides?}) 指定前置实例；Use(assembly, provider, {slot, through, inputs?}) 绑定实际接收槽。模板不是装配里的实例；用已核对的 storyTitle、stepId 与实例路径定位，不用显示序号当标识。只改一个实例时不要改共享模板。`,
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
Create(fulfillment, bill, {id: "bill", actor: s, activity: "开票", asOf: "2026-08-10T09:01:00+08:00", values: {amount: CNY(3900)}, basedOn: [Step(order, "signed")]})
Story("验证购课", {rootStory:fulfillment})`,
      },
    ],
  },
  'eml/rules': {
    title: '守卫、派生、条件选择和业务反例',
    kind: 'guide',
    text: `Require(label, {kind: "precondition", event: "before_write", subject: evidence}, predicate) 声明创建凭证前的守卫，可另加 counterexamples。before_write 和 on_write 分别在写入前和写入时触发，规则作用于凭证还是资源由 subject 决定。Equal(a,b)、And(a,b)、Or(a,b)、Not(a)、HasAny(collection) 和 AnyEqual(collection, field, value) 组合条件。Derive(target.field, expression) 写同型且有业务输入的派生，不读目标自身。ChangeRule(FindRule(context, label), expression) 修改已有规则，也可用 {predicate?, counterexamples?}。
If(condition, whenTrue, whenFalse) 按布尔条件取一个值。两个分支必须同型且类型明确；结果仍是该类型。可嵌套、用 const 命名，或传入 Derive、ChangeRule、Require 和其他规则算子。回放只计算选中的分支，但条件和两个分支所引用的凭证仍须按现有规则绑定。只用 If，不用 ? :、其他函数名或带引号的 CEL。两种口径都须有业务依据；不能从独立案例的预期倒推费率或补写缺失政策。已有守卫若不允许新增情形，先核对它的原适用范围和反例；经授权在同一稿中按实际约束修订守卫及派生，保存后分别回放原例和新例。
Counterexample(step, {id: "short-return", title: "只返还一件不能结单", inputs: {returnedUnits: 1}}) 锚定守卫所管凭证的可通过步骤。替换可提交输入，由同一规则拒收，不手填失败码。修改规则时省略 counterexamples 则保留，空列表则清除。`,
    related: [
      { path: 'patterns/repair-return', when: '比较齐件正向演练和短返拒收' },
      { path: 'eml/money', when: '需要金额、比例、集合与结算算子' },
      { path: 'eml/time', when: '需要时间比较和截止签名' },
      { path: 'diagnostics/semantics', when: '规则类型、依赖或时钟不成立' },
    ],
    eml: [
      {
        program: `${payable}
DeclareFields(bill, {split:Bool(), agreedPart:MoneyType("CNY")})
DeclareFields(payment, {expected:MoneyType("CNY")})
Derive(payment.expected, If(bill.split, bill.agreedPart, bill.amount))`,
      },
      {
        program: `${bill}\nDerive(bill.expiredAt, If(bill.startedAt, Clock(), bill.startedAt))`,
        rejection: { status: 'invalid', code: 'rule.type' },
      },
    ],
  },
  'eml/breach': {
    title: '欠付、超期与故事支线',
    kind: 'guide',
    text: `Story(title, {context: context, provenance:"simulation", fork: Step(story, stableId), asOf: asOf}) 以确切步骤建立支线，保留原交接依据。只问有无凭证或指定时点的结果时，用 rehearse 的 what_if，不写新故事。
分开核对约定截止与确认回执。未见确认不等于已处罚；退回余额不等于课程已重新上架；免付资格不自动转给其他账号或课程。
明确要求修订时，先定位原请求。Require(规则名,{kind:"breach",event:"on_deadline",subject:原请求},GreaterOrEqual(Clock(),原请求.expiredAt)) 表示到期触发。若已确认到期仍履行原请求、不因超时启动其他处置，用 Require(处置规则名,{kind:"breach",event:"on_deadline",subject:原请求},false) 表示仅到期不触发违约处置；规则名写清履行责任。它不延长截止、不关闭请求，也不豁免其他违约条件。保留原完成条件，用原请求比较正常和超期的结果；不要为此添加失效、补偿或终局凭证。收到不合格回执时用 event:"on_write",subject:确认,request:原请求，按具体字段判定。
Reference(处置凭证,原请求,{flowKind:"automatic_expiry",breachRule:规则名,notes:处置条件}) 逐项绑定该请求已有或本稿先声明的唯一违约规则，不能传内部 ID。automatic_expiry 仅绑定到期规则；breach_compensation 的处置凭证是另一项有履约人和完成凭据的 Request。escalation 还须填 terminalRemedyKind（如 arbitration、contract_termination、no_further_remedy）。后者仅用于明确无额外责任。自动失效或终局处置可传已有其他凭证或新凭证名称，新增时可指定 responsible，默认沿用原请求责任方。不要仅写说明或用普通二参数引用代替处置。`,
    related: [
      { path: 'eml/time', when: '核对推演时钟和截止字段' },
      { path: 'methods/rehearsal', when: '只读比较有无凭证或超期差异' },
    ],
    eml: [
      {
        program: `${signed}
const billStep = Create(flow, bill, {id: "bill", actor: s, activity: "开票", asOf: "2026-08-10T09:01:00+08:00", values: {amount: CNY(3900)}, basedOn: [signed]})
const branch = Story("付款超期支线", {context: c, provenance: "simulation", fork: billStep, asOf: "2026-08-11T09:02:00+08:00"})
Create(branch, payment, {id: "late", actor: b, activity: "逾期付款", asOf: "2026-08-11T09:03:00+08:00", basedOn: [billStep]})`,
      },
      {
        program: `${signed}
const billStep = Create(flow, bill, {id:"bill", actor:s, activity:"开票", asOf:"2026-08-10T09:01:00+08:00", values:{amount:CNY(3900)}, basedOn:[signed]})
Create(flow, payment, {id:"paid", actor:b, activity:"付款", asOf:"2026-08-10T09:30:00+08:00", basedOn:[billStep]})
Require("账单到期",{kind:"breach",event:"on_deadline",subject:bill},And(GreaterOrEqual(Clock(),bill.expiredAt),Not(HasAny(Collection(payment)))))
Reference("账单失效记录",bill,{flowKind:"automatic_expiry",breachRule:"账单到期",notes:"到期未支付的账单自动失效"})`,
      },
    ],
  },
  'eml/review': {
    title: '假设、争议与第二例的 EML 签名',
    kind: 'guide',
    text: `Assume(storyOrStep, options) 登记待确认假设。options 包含 impact、category、summary、rationale、currentChoice 和 alternatives（每项有 id、label、businessEffect）。Dispute(step, options) 登记待审争议，options 包含 title、challengerRole、claim、field、evidence（每项有 step、evidenceLabel、field、explanation）、verdict 和可选的 suggestedGapFix。补证沿用原 claim、目标步骤与字段，只提交可核实的新证据。不能在 EML 预设批准状态或伪造原件字段；保存待决记录不等于确认口径。
Variation(baseStory, secondStory, {}) 关联独立第二例；kind 可为 "pre_contract" 或 "roleify_and_invert_dependency"，后者需在实际使用第二例的新装配绑定接收槽。若接收确认已引用凭证角色，用 InvertDependency(localConfirmation, alternativeConfirmation, {mode:"reuse",role:existingEvidenceRole}) 接入新提供方。原来为确切直连时，先声明 kind:"evidence" 的新角色，用 InvertDependency(localConfirmation, originalConfirmation, {mode:"reuse",role:newRole}) 抽取，再 Assign(alternativeConfirmation, newRole)。新装配用 Use(assembly, secondStory, {slot:slot, through:proof}) 绑定具体凭证，再登记 Variation(baseStory, secondStory, {kind:"roleify_and_invert_dependency", assembly:assembly})。保留旧故事和原依据；扩大认可范围由宿主审批。`,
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
修改既有操作授权或交付关联先 inspect detail，核对完整现值和作用范围，按本轮意图提交，由宿主核对并审批，不能用预览替代授权。每条 Change 只改一项，整项替换，保留其他仍需的操作。复用 patterns/subscription 的示例：用 FindProduct("阅读权益") 定位已有资源，Change(right,{access:[{operation:"create",scope:"global",roles:[operator]},{operation:"read",scope:"own",roles:[reader]}]})；Change(receipt,{delivery:{request:access,resource:right,requestUse:"request",resultUse:"access"}})。更新回执须显式给出原申请，其他选项同 Confirmation。仅在明确要求撤销整项时用 access:false 或 delivery:false。不能用修改授权来掩盖演练缺少主体或权益事实。
ChangeStep(Step(FindStory("故事标题"), "稳定步骤 ID"), {values?, asOf?, remove?, activity?, narration?}) 只修改指定步骤；例如 {values:{returnedUnits: 2}} 只改返还数量，不重写其他值。规则先按归属与名称用 FindRule 定位，再 ChangeRule；公式修订不是改样本。execute 的源码补丁是修退回的稿件，不是更改已保存模型的 JSON 补丁。`,
    related: [
      { path: 'methods/local-edit', when: '核对选区、实例或原件字段' },
      { path: 'patterns/subscription', when: '复用原申请、权益写入和开通回执' },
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
