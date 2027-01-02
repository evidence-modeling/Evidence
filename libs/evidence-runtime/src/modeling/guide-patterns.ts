import type { GuideDocuments } from './guide-content.js';

const procurementContract = `const d = Context("设备采购", {kind: "domain"})
const c = Context("设备采购合同", {kind: "contract"})
const buyer = Role(c, "采购方", {kind: "party"})
const seller = Role(c, "供货方", {kind: "party"})
const equipment = Product("检测设备", {domain: d})
const agreement = Contract(c, "设备采购协议", {buyer: buyer, seller: seller, subject: equipment})`;

const salesBill = `const d = Context("图书销售", {kind: "domain"})
const c = Context("图书销售合同", {kind: "contract"})
const buyer = Role(c, "购书人", {kind: "party"})
const seller = Role(c, "书店", {kind: "party"})
const book = Product("旅行指南", {domain: d, price: CNY(2900)})
const agreement = Contract(c, "购书协议", {buyer: buyer, seller: seller, subject: book})
const bill = Request(agreement, "应付账单", {responsible: seller, debtor: buyer, amount: MoneyType("CNY")})`;

const serviceChannel = `const pre = Context("巡检服务征询", {kind: "pre_contract"})
const client = Role(pre, "征询方", {kind: "party"})
const proposer = Role(pre, "方案提交方", {kind: "party"})`;

const repairReturn = `const d = Context("器材维修", {kind: "domain"})
const c = Context("维修返还", {kind: "contract"})
const customer = Role(c, "送修方", {kind: "party"})
const shop = Role(c, "维修方", {kind: "party"})
Assign(Party("演练器材商", {domain: d}), customer)
Assign(Party("演练维修店", {domain: d}), shop)
const service = Product("器材维修服务", {domain: d})
const agreement = Contract(c, "器材维修协议", {buyer: customer, seller: shop, subject: service, id: {type: Id(), label: "维修协议编号"}})
const request = Request(agreement, "送修交接单", {responsible: customer, debtor: shop, id: {type: Id(), label: "交接单号"}, units: {type: Integer(), label: "送修件数"}})
Deadline(request, {after: request.startedAt, within: Hours(48)})
const returned = Confirmation(request, "维修返还单", {responsible: shop, returnedUnits: {type: Integer(), label: "返还件数"}})
const flow = Story("送修并返还器材", {context: c, provenance: "simulation"})
const example = Story("器材商送修经历", {provenance: "simulation"})
const signed = Create(flow, agreement, {id: "signed", actor: customer, target: shop, activity: "签署", narration: "器材商和维修店签署维修协议。", asOf: "2026-08-10T09:00:00+08:00"})
const handed = Create(flow, request, {id: "handed-over", actor: customer, target: shop, activity: "移交", narration: "器材商将待修器材交给维修店。", asOf: "2026-08-10T09:10:00+08:00", values: {units: 2}, basedOn: [signed]})
const receipt = Create(flow, returned, {id: "returned", actor: shop, target: customer, activity: "返还", narration: "维修店向器材商返还已修器材。", asOf: "2026-08-11T10:00:00+08:00", values: {returnedUnits: 2}, basedOn: [handed]})
Call(example, flow, {id: "repair"})
const short = Counterexample(receipt, {id: "short-return", title: "只返还一件不能结单", inputs: {returnedUnits: 1}})
Require("齐件返还才结单", {kind: "precondition", event: "before_write", subject: returned, counterexamples: [short]}, Equal(returned.returnedUnits, request.units))
Assume(receipt, {impact: "high", category: "deadline_and_breach", summary: "何时认定返还完成", rationale: "已约定齐件返还，未约定是否另需送修方签收", currentChoice: "本例按维修方出具返还单演练", alternatives: [{id: "customer-signoff", label: "以送修方签收为准", businessEffect: "未签收时维修方仍需补取签收凭据"}]})
Dispute(receipt, {title: "是否齐件返还", challengerRole: "送修方", claim: "送修两件，本次只返还了一件", field: "returnedUnits", evidence: [{step: handed, evidenceLabel: "送修交接单", field: "units", explanation: "对照本笔送修件数"}, {step: receipt, evidenceLabel: "维修返还单", field: "returnedUnits", explanation: "核对同笔返还单的件数"}], verdict: "演练的两张单均载明两件，符合齐件返还规则；不能据此证明实际签收。"})`;

export const patternGuides = {
  'patterns/negotiation': {
    title: '按同一次征询核对报价',
    kind: 'guide',
    text: `仅在确有征询时区分提出需求、报价和接受。每次回应都要指向这一次征询，核对标的、所报数量、计价单位和版本；不能拿同类另一笔询价作依据。多轮报价保留各轮条件，成交只引用实际采纳的一版。
询价和报价的时限分别按各自约定起算。到期未回应、过期后接受或只接受部分条件是否有效，按原约定处理，不能从一个期限推断另一个。`,
    related: [
      { path: 'patterns/pricing', when: '只有卖方提出条件，未见征询' },
      { path: 'eml/fulfillment', when: '声明征询和对应报价' },
      { path: 'eml/time', when: '核对不同渠道各自的有效期' },
    ],
  },
  'patterns/direct-contract': {
    title: '直接确认成交条件',
    kind: 'guide',
    text: '没有独立的征询或报价时，不补签约前的单据。确认谁在何时以什么方式接受了哪项条件：提交订单未必等于对方已接单。保留本笔标的、数量、成交价及其依据；已有生效条件的，不提前发起后续履约。',
    related: [
      { path: 'patterns/pricing', when: '区分接受既有报价与直接约定' },
      { path: 'eml/money', when: '按成交条件计算金额' },
    ],
  },
  'patterns/delivery': {
    title: '分项、分批与阶段交付',
    kind: 'guide',
    text: '按原文确定是一次请求多次交付，还是各有独立请求。每份交付指向对应请求和明细或批次，验收引用本批交付；区分交付方出具、接收方签收和质量判定。按约定范围去重后核对累计与未完成部分，不拿同批两张凭证抵两批。仅在约定了前置条件时，用上阶段的实际结果决定下一阶段能否启动或结算。',
    related: [
      { path: 'methods/fulfillment', when: '辨认各项请求与确认责任' },
      { path: 'eml/assembly', when: '指向具体批次和前置步骤' },
      { path: 'eml/rules', when: '验证重复、缺项与阶段放行' },
    ],
  },
  'patterns/settlement': {
    title: '按账期或收入核算',
    kind: 'guide',
    text: `先确定结算双方、依据的约定和可计入的原件。周期计费按实际期间、用量和当时适用的价格核算，区分账单、付款和到账。合并付款仍要逐笔对应被核销的申请，不重复计入，不自行另开汇总申请。
分成先查分成约定与可分配收入，区分下单金额和已确认收入。逐笔核对受益人、计入期间、退款与扣减，再按适用规则计算份额。分成应付不等于已付；结算周期、比例、舍入与退款追溯均不能从示例继承。`,
    related: [
      { path: 'patterns/cross-contract', when: '结算依赖另一份约定的实收' },
      { path: 'patterns/sales', when: '区别应付和实际到账' },
      { path: 'eml/money', when: '表达金额和分摊规则' },
    ],
  },
  'patterns/refund': {
    title: '退款资格与实际退回',
    kind: 'guide',
    text: '取消不等于退款，退还押金也不等于退货款。先定位本次请求、原付款与实收，核对触发条件、已退金额及允许扣减的依据。区分应退、发起退回和实际收到；未到账不能结清。是否需要收回权益、调整分成或释放预约，按本次约定判断。',
    related: [
      { path: 'eml/time', when: '按申请或收到时点核对退改条件' },
      { path: 'eml/money', when: '计算可退余额' },
      { path: 'methods/fulfillment', when: '查明退回与确认责任' },
    ],
  },
  'patterns/cross-contract': {
    title: '让同一原件在另一份约定中作证',
    kind: 'guide',
    text: '指出原件由谁为哪笔业务出具，在另一份约定中用于哪个判断。按业务编号、标的、归属和适用范围关联实际实例，保留原件的责任方与来源，不重复创建凭证，也不转移原合同责任。原件能证明交付时，不当然证明另一方已经验收或已完成结算。',
    related: [
      { path: 'concepts/evidence', when: '区分原件与引用用途' },
      { path: 'eml/scenes', when: '传入其他场景的实际结果' },
    ],
  },
  'patterns/performance': {
    title: '内部目标与考核',
    kind: 'guide',
    text: '先区分内部目标约定和外部买卖。明确目标承担者、核对者、考核周期与达成标准，按实际工作成果及验收记录判断可计入范围。跨团队或跨期汇总时核对归属和重复计入。达成目标不自动产生奖金、交易或付款义务。',
    related: [
      { path: 'concepts/context', when: '区分内部职责与对外承诺' },
      { path: 'concepts/rules', when: '核对成果计入与累计依据' },
    ],
  },
  'patterns/pricing': {
    title: '判断价格的来源与效力',
    kind: 'guide',
    text: `看到“定价、标价、按此购买、询价、成交”时，先查谁在何时对什么提出条件、对方能否据此成交。公开与否不是判断标准。
- 仅供展示、估算或内部参考：确属标的属性才可记 Product.price；仅浏览、试用或看到数字不证明有报价，也不产生期限。
- 卖方主动发布可被接受的交易条件：这是主动 Proposal，可面向不特定买方，无需先有询价。记录提出方、标的、适用价格和有依据的有效期；不要虚构 RFP。
- 双方直接约定成交价，没有独立报价过程：直接签约，在合同记录当次条件，不倒造协商。
- 确有征询并期待方案：用 RFP；回应时让 Proposal 对应本次征询和同一标的，分别核对双方时点、数量和期限。不能因“采购”自动补询报价。
- 历史成交看当时合同、订单和实际采纳的报价版本，不能拿今天的目录价改写旧单。核对成交单价、数量、应付及实际收款各自来源。演练可以补相容样本，不自行认定调价追溯、过期可用或差额处理。验证改价后旧单依据不变；若影响既有付款请求，指出需要核实的处置口径。`,
    related: [
      { path: 'eml/fulfillment', when: '声明主动方案、征询与响应' },
      { path: 'eml/money', when: '直接签约并从成交单价计算总额' },
      { path: 'eml/time', when: '按各自发出时点推导有效期' },
      { path: 'diagnostics/evidence', when: '渠道缺标的或责任方' },
    ],
    eml: [
      {
        program: `const d = Context("出版业务", {kind:"domain"})
const book = Product("山水图册", {domain:d})
const pre = Context("图册销售报价", {kind:"pre_contract"})
const seller = Role(pre, "报价方", {kind:"party"})
Assign(Party("示例书店", {domain:d}), seller)
const offer = Channel(pre, "公开销售报价", {kind:"proposal",responsible:seller,unitPrice:{type:MoneyType("CNY"),label:"报价单价"}})
Reference(offer, book)
const publish = Story("主动发布图册报价", {context:pre,provenance:"simulation"})
Create(publish, offer, {id:"publish",actor:seller,activity:"发布报价",asOf:"2026-09-01T08:00:00Z",values:{unitPrice:CNY(3200),expiredAt:"2026-09-08T08:00:00Z"}})`,
      },
    ],
  },
  'patterns/third-party': {
    title: '按责任识别外部系统',
    kind: 'guide',
    text: `遇到接口、支付、物流、通知或回调，先查谁承担什么责任、谁提供可核验的结果。不能按 API 数量、部署位置或系统名称划分业务。
- 只传话、传图或转发数据，是办理方式，不新增义务。自己的公式仍是规则；独立可替换的内部计算才考虑领域能力。
- 外部核验或回调提供独立结果，可用 third_party 能力或回调。核对输出、业务编号和对应请求；回调执行者不取代原责任方，也不凭通知自动认定到账或交付。
- 另有承诺、当事方和交付凭证时，按独立服务合同表达并引用其结果。提供技术能力与承担服务义务可以并存。例如承运人承诺送达不同于只查询运单。
演练可补外部输出样本，不能代作真实确认。核对缺回调、串单或核验失败时哪项请求仍缺证，未约定的不自动补成功、赔付或重试。`,
    related: [
      { path: 'concepts/roles', when: '区分经办人、业务角色和计算能力' },
      { path: 'eml/roles', when: '参考内部计算、外部核验及回调示例' },
      { path: 'eml/fulfillment', when: '核对责任方、回调和交付结果' },
      { path: 'diagnostics/semantics', when: '能力输出没有绑定到具体凭证' },
    ],
  },
  'patterns/repair-return': {
    title: '首稿：器材送修与齐件返还',
    kind: 'example',
    text: '本例约定移交后 48 小时内返还，原批次器材齐件才能结单；是否还需送修方签收仍待定。Deadline 从移交时点推导交接单的 expiredAt，不手填；返还件数由维修店独立记录。程序包含三步模拟、齐件守卫、短返拒收反例、待决签收口径和返还字段争议。名称、件数和时点仅用于演练。',
    related: [
      { path: 'methods/first-draft', when: '把完整范例改成材料支持的最小主线' },
      { path: 'eml/rules', when: '编写齐件守卫或反例' },
      { path: 'eml/time', when: '用真实约定的时长推导演练截止' },
      { path: 'eml/review', when: '登记签收口径或字段争议' },
    ],
    eml: [{ program: repairReturn }],
  },
  'patterns/procurement': {
    title: '采购：交货与验收',
    kind: 'example',
    text: '本例采购方发出交货请求，供货方交付，采购方另行验收。另有询价纪要只作留存，不能代替交货或验收；没有纪要时不要补造。留存原件仍要核对责任方。',
    related: [
      { path: 'patterns/pricing', when: '判断有无签约前的独立交易条件' },
      { path: 'eml/fulfillment', when: '核对采购请求、交付和验收三张凭证' },
      { path: 'diagnostics/evidence', when: '留存原件缺责任方' },
    ],
    eml: [
      {
        program: `${procurementContract}
SupportingEvidence(agreement, "询价纪要", {responsible: buyer, archiveNo: Text()})
const order = Request(agreement, "交货通知", {responsible: buyer, debtor: seller})
const shipped = Confirmation(order, "供货交接单", {responsible: seller, trackingNo: Text()})
Confirmation(shipped, "设备验收单", {responsible: buyer, acceptanceNo: Text()})`,
      },
      {
        program: `${procurementContract}
SupportingEvidence(agreement, "询价纪要", {archiveNo: Text()})`,
        rejection: { status: 'invalid', code: 'evidence.responsible' },
      },
    ],
  },
  'patterns/sales': {
    title: '销售：应付、付款与实收',
    kind: 'example',
    text: '本例图书目录价仅作参考。卖方出具账单，买方付款，卖方再核对交易号与实收金额。三张凭证分别取证，不能让卖方直接用自出账单确认到账。',
    related: [
      { path: 'patterns/pricing', when: '判断参考价、报价和实际成交价' },
      { path: 'eml/money', when: '核对金额字段和结算依据' },
      { path: 'diagnostics/evidence', when: '确认链缺付款原件' },
    ],
    eml: [
      {
        program: `${salesBill}
const payment = Confirmation(bill, "购书人付款凭证", {responsible: buyer, paid: MoneyType("CNY")})
Confirmation(payment, "书店实收", {responsible: seller, received: MoneyType("CNY"), transaction: Text()})`,
      },
      {
        program: `${salesBill}
Confirmation(bill, "书店实收", {responsible: seller})`,
        rejection: {
          status: 'needs_facts',
          code: 'confirmation.intermediate',
        },
      },
    ],
  },
  'patterns/subscription': {
    title: '溪桥课堂：从试读到开通与确认',
    kind: 'example',
    text: '模拟例：小林试读后自己订阅。同一人担任领域读者和合同买方。付款与平台实收分列。用实收申请开通，权益管理员按申请写入阅读权益，平台再据原申请和生效的权益出具回执。本例承诺到开通为止，不要求每次阅读都出具回执。article 是预先存在的试读内容，演练时须提供该实例。金额、请求截止和时点仅是模拟样本，不是浏览期限或通用业务约定。',
    related: [
      { path: 'eml/scenes', when: '绑定已有实例与前幕结果' },
      { path: 'eml/fulfillment', when: '核对请求和确认的依据' },
    ],
    eml: [
      {
        program: `const d = Context("溪桥课堂",{kind:"domain"})
const lin = Person("小林",{domain:d})
const reader = Role(d,"读者",{kind:"party"})
Assign(lin,reader)
const operator = Role(d,"权益管理员",{kind:"party"})
const column = Product("系统设计专栏",{domain:d,price:CNY(3900),access:[{operation:"list",scope:"public"}]})
const trial = Resource("免费试读内容",{domain:d,access:[{operation:"read",scope:"public"}],fields:{content:Text()}})
const right = Resource("阅读权益",{domain:d,access:[{operation:"create",scope:"global",roles:[operator]}],fields:{account:Text()}})
const browse = Story("浏览专栏",{context:d,provenance:"simulation",root:column})
Read(browse,column,{cardinality:"many",id:"catalog",actor:reader,activity:"浏览公开专栏",scope:"public"})
const sample = Story("免费试读",{context:d,provenance:"simulation",root:trial,inputs:{article:trial}})
Read(sample,trial,{cardinality:"one",id:"read",actor:reader,activity:"免费试读",target:"input.article",scope:"public"})
const c = Context("订阅",{kind:"contract"})
const buyer = Role(c,"订阅人",{kind:"party"})
const seller = Role(c,"平台",{kind:"party"})
Assign(lin,buyer)
Assign(Party("溪桥课堂运营方",{domain:d}),seller)
const sale = Contract(c,"订阅协议",{buyer:buyer,seller:seller,subject:column})
const bill = Request(sale,"账单",{responsible:seller,debtor:buyer,id:Id(),amount:MoneyType("CNY")})
const payment = Confirmation(bill,"付款凭证",{responsible:buyer,amount:MoneyType("CNY")})
const paid = Confirmation(payment,"实收确认",{responsible:seller,amount:MoneyType("CNY")})
const access = Request(sale,"开通申请",{responsible:buyer,debtor:seller,basedOn:paid,id:Id()})
const receipt = Confirmation(access,"开通回执",{responsible:seller,delivery:{resource:right,requestUse:"request",resultUse:"access"}})
const purchase = Story("订阅付款",{context:c,provenance:"simulation"})
const signed = Create(purchase,sale,{id:"signed",actor:buyer,target:seller,activity:"订阅",asOf:"2026-08-10T09:00:00+08:00"})
const billed = Create(purchase,bill,{id:"bill",actor:seller,target:buyer,activity:"出账",asOf:"2026-08-10T09:01:00+08:00",values:{amount:CNY(3900),expiredAt:"2026-08-10T09:30:00+08:00"},basedOn:[signed]})
const sent = Create(purchase,payment,{id:"pay",actor:buyer,target:seller,activity:"付款",asOf:"2026-08-10T09:02:00+08:00",values:{amount:CNY(3900)},basedOn:[billed]})
const received = Create(purchase,paid,{id:"received",actor:seller,target:buyer,activity:"确认实收",asOf:"2026-08-10T09:03:00+08:00",values:{amount:CNY(3900)},basedOn:[sent]})
Create(purchase,access,{id:"requested",actor:buyer,target:seller,activity:"申请开通",asOf:"2026-08-10T09:04:00+08:00",values:{expiredAt:"2026-08-10T09:20:00+08:00"},basedOn:[signed,received]})
const grant = Story("开通权益",{context:d,provenance:"simulation",root:right,inputs:{request:access}})
Create(grant,right,{id:"enabled",actor:operator,activity:"开通阅读权益",asOf:"2026-08-10T09:05:00+08:00",uses:{request:"input.request"},values:{account:"lin"}})
const certify = Story("履约确认",{context:c,provenance:"simulation",inputs:{request:access,access:right}})
Create(certify,receipt,{id:"confirmed",actor:seller,target:buyer,activity:"确认已开通",asOf:"2026-08-10T09:06:00+08:00",basedOn:["input.request"],uses:{access:"input.access"}})
const b = Story("小林订阅专栏",{provenance:"simulation",inputs:{article:trial}})
Call(b,browse,{id:"browse"})
Call(b,sample,{id:"sample",bindings:{article:"input.article"}})
Narrate(b,{id:"think",text:"小林考虑是否购买。"})
Call(b,purchase,{id:"purchase"})
Call(b,grant,{id:"grant",bindings:{request:"purchase#requested"}})
Call(b,certify,{id:"confirm",bindings:{request:"purchase#requested",access:"grant#enabled"}})`,
      },
    ],
  },
  'patterns/service': {
    title: '服务：方案与交付',
    kind: 'example',
    text: '本例有明确的服务征询和响应方案；实际服务义务由合同定义，完成与验收各留凭证。渠道只能显式标为 service，提交方案并不证明被采纳或已履约。',
    related: [
      { path: 'concepts/obligations', when: '分辨方案和已生效义务' },
      { path: 'eml/fulfillment', when: '建签约前渠道和交付凭证' },
      { path: 'diagnostics/evidence', when: '修正渠道标的错误' },
    ],
    eml: [
      {
        program: `${serviceChannel}
const brief = Channel(pre, "巡检服务征询单", {kind: "rfp", subjectMatter: "service", responsible: client, scope: Text()})
const offer = Channel(pre, "巡检服务方案", {kind: "proposal", subjectMatter: "service", responsible: proposer, offerNo: Text()})
Reference(offer, brief)
const d = Context("巡检业务", {kind: "domain"})
const c = Context("巡检服务合同", {kind: "contract"})
const buyer = Role(c, "委托方", {kind: "party"})
const seller = Role(c, "服务方", {kind: "party"})
const service = Product("例行巡检服务", {domain: d})
const agreement = Contract(c, "巡检协议", {buyer: buyer, seller: seller, subject: service})
const request = Request(agreement, "巡检请求", {responsible: buyer, debtor: seller})
const report = Confirmation(request, "巡检完成单", {responsible: seller, reportNo: Text()})
Confirmation(report, "巡检验收单", {responsible: buyer})`,
      },
      {
        program: `${serviceChannel}
Channel(pre, "巡检服务征询单", {kind: "rfp", subjectMatter: "product", responsible: client})`,
        rejection: { status: 'invalid', code: 'channel.subject' },
      },
    ],
  },
} satisfies GuideDocuments<'patterns'>;
