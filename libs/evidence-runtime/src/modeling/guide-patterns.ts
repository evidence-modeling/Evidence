import type { GuideSection } from './guide-content.js';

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
const agreement = Contract(c, "器材维修协议", {buyer: customer, seller: shop, subject: service, id: Id()})
const request = Request(agreement, "送修交接单", {issuer: customer, debtor: shop, id: Id(), units: Integer()})
Deadline(request, {after: request.startedAt, within: Hours(48)})
const returned = Confirmation(request, "维修返还单", {issuer: shop, returnedUnits: Integer()})
const flow = Story("送修并返还器材", {context: c, provenance: "simulation"})
const signed = Perform(flow, agreement, {id: "signed", actor: customer, target: shop, activity: "签署", narration: "器材商和维修店签署维修协议。", asOf: "2026-08-10T09:00:00+08:00"})
const handed = Perform(flow, request, {id: "handed-over", actor: customer, target: shop, activity: "移交", narration: "器材商将待修器材交给维修店。", asOf: "2026-08-10T09:10:00+08:00", values: {units: 2}, basedOn: [signed]})
const receipt = Perform(flow, returned, {id: "returned", actor: shop, target: customer, activity: "返还", narration: "维修店向器材商返还已修器材。", asOf: "2026-08-11T10:00:00+08:00", values: {returnedUnits: 2}, basedOn: [handed]})
const short = Counterexample(receipt, {id: "short-return", title: "只返还一件不能结单", inputs: {returnedUnits: 1}})
Require("齐件返还才结单", {kind: "precondition", event: "before_emit", subject: returned, counterexamples: [short]}, Equal(returned.returnedUnits, request.units))
Assume(receipt, {impact: "high", category: "deadline_and_breach", summary: "何时认定返还完成", rationale: "已约定齐件返还，未约定是否另需送修方签收", currentChoice: "本例按维修方出具返还单演练", alternatives: [{id: "customer-signoff", label: "以送修方签收为准", businessEffect: "未签收时维修方仍需补取签收凭据"}]})
Dispute(receipt, {title: "是否齐件返还", challengerRole: "送修方", claim: "送修两件，本次只返还了一件", field: "returnedUnits", evidence: [{step: handed, evidenceLabel: "送修交接单", field: "units", explanation: "对照本笔送修件数"}, {step: receipt, evidenceLabel: "维修返还单", field: "returnedUnits", explanation: "核对同笔返还单的件数"}], verdict: "演练的两张单均载明两件，符合齐件返还规则；不能据此证明实际签收。"})`;

export const patternGuide = {
  title: '首稿与采购、销售、服务范例',
  use: '按材料选择最接近的凭证链，匹配不是事实。无匹配也从业务触发、责任与交接写最小主线；不要预设用户项目名称和条款。',
  entries: [
    {
      title: '首稿：器材送修与齐件返还',
      use: '示例约定移交后 48 小时内返还，齐件才能结单，未约定是否另需送修方签收。截止时刻由 Deadline 推导，实际返还件数由维修店记录。用一份 EML 写主线、正向演练、齐件守卫和一件未返的拒收反例，另登记待决签收口径及可举证争议。名称、件数和时点均仅用于演练。',
      actions: [
        '交接单的 expiredAt 由移交时点和约定的 48 小时推算，不手填。用 execute(intent: apply) 一次提交；不要求用户先预览，不将待决签收口径确认成事实。',
      ],
      eml: [{ program: repairReturn }],
    },
    {
      title: '采购：交货与验收',
      use: '采购方发交货请求，供货方交付，采购方再验收。询价纪要单独留存，不充当验收。',
      actions: ['核对协议的买卖角色、交付原件与验收原件，再按下例区分三者。'],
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
    {
      title: '销售：应付、付款与实收',
      use: '应付账单、买方付款凭证与卖方实收分开，金额不是由前一步自动复制的事实。',
      actions: [
        '标价直接用 Product 的 price，不用常数 Derive；实收须以卖方核对到的付款记录和交易号为依据。',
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
    {
      title: '服务：方案与交付',
      use: '在签约前记录服务征询及方案；实际服务义务由合同定义，完成与验收各留凭证。',
      actions: [
        '分别核对征询阶段和实际签约、交付阶段；提交方案不证明被采纳或已履约。',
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
  ],
  counterexample:
    '不要把范例的标的、额度、身份关系或签发方直接套成当前项目的事实。',
} satisfies GuideSection;
