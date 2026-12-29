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
const bill = Request(agreement, "应付账单", {issuer: seller, debtor: buyer, amount: MoneyType("CNY")})`;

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
const request = Request(agreement, "送修交接单", {issuer: customer, debtor: shop, id: {type: Id(), label: "交接单号"}, units: {type: Integer(), label: "送修件数"}})
Deadline(request, {after: request.startedAt, within: Hours(48)})
const returned = Confirmation(request, "维修返还单", {issuer: shop, returnedUnits: {type: Integer(), label: "返还件数"}})
const flow = FulfillmentStory("送修并返还器材", {context: c, provenance: "simulation"})
const example = BusinessStory("器材商送修经历", {provenance: "simulation"})
const signed = Perform(flow, agreement, {id: "signed", actor: customer, target: shop, activity: "签署", narration: "器材商和维修店签署维修协议。", asOf: "2026-08-10T09:00:00+08:00"})
const handed = Perform(flow, request, {id: "handed-over", actor: customer, target: shop, activity: "移交", narration: "器材商将待修器材交给维修店。", asOf: "2026-08-10T09:10:00+08:00", values: {units: 2}, basedOn: [signed]})
const receipt = Perform(flow, returned, {id: "returned", actor: shop, target: customer, activity: "返还", narration: "维修店向器材商返还已修器材。", asOf: "2026-08-11T10:00:00+08:00", values: {returnedUnits: 2}, basedOn: [handed]})
Scene(example, flow, {id: "repair"})
const short = Counterexample(receipt, {id: "short-return", title: "只返还一件不能结单", inputs: {returnedUnits: 1}})
Require("齐件返还才结单", {kind: "precondition", event: "before_emit", subject: returned, counterexamples: [short]}, Equal(returned.returnedUnits, request.units))
Assume(receipt, {impact: "high", category: "deadline_and_breach", summary: "何时认定返还完成", rationale: "已约定齐件返还，未约定是否另需送修方签收", currentChoice: "本例按维修方出具返还单演练", alternatives: [{id: "customer-signoff", label: "以送修方签收为准", businessEffect: "未签收时维修方仍需补取签收凭据"}]})
Dispute(receipt, {title: "是否齐件返还", challengerRole: "送修方", claim: "送修两件，本次只返还了一件", field: "returnedUnits", evidence: [{step: handed, evidenceLabel: "送修交接单", field: "units", explanation: "对照本笔送修件数"}, {step: receipt, evidenceLabel: "维修返还单", field: "returnedUnits", explanation: "核对同笔返还单的件数"}], verdict: "演练的两张单均载明两件，符合齐件返还规则；不能据此证明实际签收。"})`;

export const patternGuides = {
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
    text: '采购方发出交货请求，供货方交付，采购方另行验收。询价纪要只留存，不能代替交货或验收；留存原件仍要核对签发方。',
    related: [
      { path: 'eml/fulfillment', when: '核对采购请求、交付和验收三张凭证' },
      { path: 'diagnostics/evidence', when: '留存原件缺签发方' },
    ],
    eml: [
      {
        program: `${procurementContract}
SupportingEvidence(agreement, "询价纪要", {issuer: buyer, archiveNo: Text()})
const order = Request(agreement, "交货通知", {issuer: buyer, debtor: seller})
const shipped = Confirmation(order, "供货交接单", {issuer: seller, trackingNo: Text()})
Confirmation(shipped, "设备验收单", {issuer: buyer, acceptanceNo: Text()})`,
      },
      {
        program: `${procurementContract}
SupportingEvidence(agreement, "询价纪要", {archiveNo: Text()})`,
        rejection: { status: 'invalid', code: 'evidence.issuer' },
      },
    ],
  },
  'patterns/sales': {
    title: '销售：应付、付款与实收',
    kind: 'example',
    text: '卖方应付账单、买方付款凭证与卖方实收是三张不同凭证。已知标价写 Product 的 price，不用常数 Derive。先核对买方付款，再记录卖方查得的交易号与实收金额，不能让卖方直接用自出账单确认到账。',
    related: [
      { path: 'eml/money', when: '核对金额字段和结算依据' },
      { path: 'diagnostics/evidence', when: '确认链缺付款原件' },
    ],
    eml: [
      {
        program: `${salesBill}
const payment = Confirmation(bill, "购书人付款凭证", {issuer: buyer, paid: MoneyType("CNY")})
Confirmation(payment, "书店实收", {issuer: seller, received: MoneyType("CNY"), transaction: Text()})`,
      },
      {
        program: `${salesBill}
Confirmation(bill, "书店实收", {issuer: seller})`,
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
const browse = DomainStory("浏览专栏",{context:d,root:column})
List(browse,column,{id:"catalog",actor:reader,activity:"浏览公开专栏",scope:"public"})
const sample = DomainStory("免费试读",{context:d,root:trial,inputs:{article:trial}})
Read(sample,trial,{id:"read",actor:reader,activity:"免费试读",target:"input.article",scope:"public"})
const c = Context("订阅",{kind:"contract"})
const buyer = Role(c,"订阅人",{kind:"party"})
const seller = Role(c,"平台",{kind:"party"})
Assign(lin,buyer)
Assign(Party("溪桥课堂运营方",{domain:d}),seller)
const sale = Contract(c,"订阅协议",{buyer:buyer,seller:seller,subject:column})
const bill = Request(sale,"账单",{issuer:seller,debtor:buyer,id:Id(),amount:MoneyType("CNY")})
const payment = Confirmation(bill,"付款凭证",{issuer:buyer,amount:MoneyType("CNY")})
const paid = Confirmation(payment,"实收确认",{issuer:seller,amount:MoneyType("CNY")})
const access = Request(sale,"开通申请",{issuer:buyer,debtor:seller,basedOn:paid,id:Id()})
const receipt = Confirmation(access,"开通回执",{issuer:seller,delivery:{resource:right,requestUse:"request",resultUse:"access"}})
const purchase = FulfillmentStory("订阅付款",{context:c,provenance:"simulation"})
const signed = Perform(purchase,sale,{id:"signed",actor:buyer,target:seller,activity:"订阅",asOf:"2026-08-10T09:00:00+08:00"})
const billed = Perform(purchase,bill,{id:"bill",actor:seller,target:buyer,activity:"出账",asOf:"2026-08-10T09:01:00+08:00",values:{amount:CNY(3900),expiredAt:"2026-08-10T09:30:00+08:00"},basedOn:[signed]})
const sent = Perform(purchase,payment,{id:"pay",actor:buyer,target:seller,activity:"付款",asOf:"2026-08-10T09:02:00+08:00",values:{amount:CNY(3900)},basedOn:[billed]})
const received = Perform(purchase,paid,{id:"received",actor:seller,target:buyer,activity:"确认实收",asOf:"2026-08-10T09:03:00+08:00",values:{amount:CNY(3900)},basedOn:[sent]})
Perform(purchase,access,{id:"requested",actor:buyer,target:seller,activity:"申请开通",asOf:"2026-08-10T09:04:00+08:00",values:{expiredAt:"2026-08-10T09:20:00+08:00"},basedOn:[signed,received]})
const grant = DomainStory("开通权益",{context:d,root:right,inputs:{request:access}})
Create(grant,right,{id:"enabled",actor:operator,activity:"开通阅读权益",asOf:"2026-08-10T09:05:00+08:00",uses:{request:"input.request"},values:{account:"lin"}})
const certify = FulfillmentStory("履约确认",{context:c,provenance:"simulation",inputs:{request:access,access:right}})
Perform(certify,receipt,{id:"confirmed",actor:seller,target:buyer,activity:"确认已开通",asOf:"2026-08-10T09:06:00+08:00",basedOn:["input.request"],uses:{access:"input.access"}})
const b = BusinessStory("小林订阅专栏",{provenance:"simulation",inputs:{article:trial}})
Scene(b,browse,{id:"browse"})
Scene(b,sample,{id:"sample",bindings:{article:"input.article"}})
Narrate(b,{id:"think",text:"小林考虑是否购买。"})
Scene(b,purchase,{id:"purchase"})
Scene(b,grant,{id:"grant",bindings:{request:"purchase#requested"}})
Scene(b,certify,{id:"confirm",bindings:{request:"purchase#requested",access:"grant#enabled"}})`,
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
const brief = Channel(pre, "巡检服务征询单", {kind: "rfp", subjectMatter: "service", issuer: client, scope: Text()})
const offer = Channel(pre, "巡检服务方案", {kind: "proposal", subjectMatter: "service", issuer: proposer, offerNo: Text()})
Reference(offer, brief)
const d = Context("巡检业务", {kind: "domain"})
const c = Context("巡检服务合同", {kind: "contract"})
const buyer = Role(c, "委托方", {kind: "party"})
const seller = Role(c, "服务方", {kind: "party"})
const service = Product("例行巡检服务", {domain: d})
const agreement = Contract(c, "巡检协议", {buyer: buyer, seller: seller, subject: service})
const request = Request(agreement, "巡检请求", {issuer: buyer, debtor: seller})
const report = Confirmation(request, "巡检完成单", {issuer: seller, reportNo: Text()})
Confirmation(report, "巡检验收单", {issuer: buyer})`,
      },
      {
        program: `${serviceChannel}
Channel(pre, "巡检服务征询单", {kind: "rfp", subjectMatter: "product", issuer: client})`,
        rejection: { status: 'invalid', code: 'channel.subject' },
      },
    ],
  },
} satisfies GuideDocuments<'patterns'>;
