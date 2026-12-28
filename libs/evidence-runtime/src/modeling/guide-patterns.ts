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
const book = Product("旅行指南", {domain: d})
const agreement = Contract(c, "购书协议", {buyer: buyer, seller: seller, subject: book})
const bill = Request(agreement, "应付账单", {issuer: seller, debtor: buyer, amount: MoneyType("CNY")})`;

const serviceChannel = `const pre = Context("巡检服务征询", {kind: "pre_contract"})
const client = Role(pre, "征询方", {kind: "party"})
const proposer = Role(pre, "方案提交方", {kind: "party"})`;

export const patternGuide = {
  title: '采购、销售与服务范例',
  use: '按真实场景选取最接近的凭证链；下面的短稿只定义模型，不是业务原件，也不预设用户项目的名称和事实。',
  entries: [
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
      actions: ['先追到买方的付款记录，再登记卖方核对到的交易号和实收金额。'],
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
