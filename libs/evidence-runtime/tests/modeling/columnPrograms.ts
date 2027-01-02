import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';

const { inputs } = parse(
  await readFile(new URL('./column-case.yaml', import.meta.url), 'utf8'),
);
export { inputs };
const x = inputs;
const t = x.rehearsalClock;
export const domain = '课程业务';
export const sales = '课程销售';
export const editorial = '专栏履约';
export const commissioning = '约稿方';
export const salesBuyer = '课程读者';
export const salesSeller = '课程销售方';
export const writer = '专栏作者';

const q = JSON.stringify;
const money = (minorUnits: number) => `CNY(${minorUnits})`;
const ctx = (label: string) => `FindContext(${q(label)})`;
const role = (context: string, label: string) =>
  `FindRole(${context}, ${q(label)})`;
const evidence = (context: string, label: string) =>
  `FindEvidence(${context}, ${q(label)})`;
const s = (title: string) => `FindStory(${q(title)})`;
const lookup = (
  context: string,
  buyer: string,
  seller: string,
  defs: Record<string, string>,
) =>
  lines(
    `const c = ${ctx(context)}`,
    `const buyer = ${role('c', buyer)}`,
    `const seller = ${role('c', seller)}`,
    ...Object.entries(defs).map(
      ([name, label]) => `const ${name} = ${evidence('c', label)}`,
    ),
  );
const lines = (...parts: string[]) => parts.filter(Boolean).join('\n');
const record = (values: Record<string, string>) =>
  `{${Object.entries(values)
    .map(([k, v]) => `${k}:${v}`)
    .join(',')}}`;
const fields = (values: Record<string, unknown>) =>
  record(
    Object.fromEntries(
      Object.entries(values).map(([name, value]) => [
        name,
        typeof value === 'object' && value && 'minorUnits' in value
          ? money(value.minorUnits as number)
          : q(value),
      ]),
    ),
  );
export const cny = (minorUnits: number) => ({ currency: 'CNY', minorUnits });
const story = (title: string) =>
  `const st = Story(${q(title)}, {context:c,provenance:"simulation"})`;
const perform = (
  id: string,
  definition: string,
  actor: 'buyer' | 'seller',
  activity: string,
  asOf: string,
  values: Record<string, unknown> = {},
  basedOn: string[] = [],
  target?: 'buyer' | 'seller',
) =>
  `const ${id} = Create(st, ${definition}, {id:${q(id)}, actor:${actor}, activity:${q(activity)}, asOf:${q(asOf)}, values:${fields(values)}, basedOn:[${basedOn.join(',')}]${target ? `,target:${target}` : ''}})`;
const expose = (...names: string[]) =>
  `Expose(st, {${names.map((name) => `${name}:${name}`).join(',')}})`;
const step = (instance: string, id: string) => `Step(${instance}, ${q(id)})`;
const use = (name: string, title: string, through?: string) =>
  lines(
    `const ${name}Story = ${s(title)}`,
    `const ${name} = Use(st, ${name}Story, {as:${q(name)}${through ? `,through:${step(`${name}Story`, through)}` : ''}})`,
  );
const assemble = (key: string, root = 'st') =>
  `const j = Story(${q(key)}, {rootStory:${root}})`;

export const identityProgram = lines(
  `const c = Context(${q(domain)}, {kind:"domain"})`,
  `Party(${q(x.platform)}, {domain:c})`,
  `Person(${q(x.editor)}, {domain:c})`,
  `Person(${q(x.author)}, {domain:c})`,
  `Person("示例手机读者", {domain:c})`,
  `Person("示例余额读者", {domain:c})`,
  `Person(${q(x.alternative.buyer)}, {domain:c})`,
  `Product(${q(x.course.title)}, {domain:c, price:${money(x.course.price)}})`,
);
export const delegation = `Represent(FindParty(${q(x.editor)}), FindParty(${q(x.platform)}), ${role(ctx(editorial), commissioning)})`;

export const saleDefs = {
  sale: '课程购买合同',
  billDef: '购课账单',
  payDef: '读者付款指令',
  receiptDef: '已到账购课回执',
  accessDef: '开通申请',
  openedDef: '开通记录',
  topupDueDef: '余额充值申请',
  topupDef: '余额充值到账',
  walletDef: '余额实扣核对',
  refundDueDef: '读者原路退款义务',
  refundDef: '退款到账回执',
  eligibilityDef: '复上架免付核验',
  refundAuditDef: '退款义务核对',
};
export const articleDefs = {
  termsDef: '专栏签约协议',
  termsFactDef: '已签协议条款确认',
  termsRequest: '签约条款登记',
  advanceDueDef: '预付义务',
  advanceDef: '预付到账回单',
  commissionDef: '备稿约稿单',
  draftsDef: '三篇备稿回执',
  launchDef: '首发记录',
  goalsDef: '周检目标报审',
  reviewDef: '周检审定回执',
  fourthDueDef: '第四讲约稿单',
  fourthDef: '第四讲原稿回执',
  weeklyDef: '周检成果核对',
  royaltyDueDef: '稿酬结算单',
  remittanceDef: '稿酬实付回单',
  updateDueDef: '第五讲交稿约定',
  bridgeDef: '备稿维持更新记录',
  checkDef: '更新核查记录',
  takedownDueDef: '专栏下架决定',
  takedownDef: '专栏下架记录',
  compensationDueDef: '作者赔付义务',
  compensationDef: '作者赔付到账回单',
  advanceAuditDef: '预付义务核对',
  royaltyAuditDef: '稿酬义务核对',
  compensationAuditDef: '赔付义务核对',
};

export const saleDefinitions = lines(
  `const c = Context(${q(sales)}, {kind:"contract"})`,
  `const buyer = Role(c, ${q(salesBuyer)}, {kind:"party"})`,
  `const seller = Role(c, ${q(salesSeller)}, {kind:"party"})`,
  ...['示例手机读者', '示例余额读者', x.alternative.buyer].map(
    (name) => `Assign(FindParty(${q(name)}), buyer)`,
  ),
  `Assign(FindParty(${q(x.platform)}), seller)`,
  `const sale = Contract(c, ${q(saleDefs.sale)}, {buyer:buyer,seller:seller,subject:FindProduct(${q(x.course.title)})})`,
  `const bill = Request(sale, ${q(saleDefs.billDef)}, {responsible:seller,debtor:buyer,id:Id(),orderNumber:Text(),account:Text(),course:Text(),method:Text(),amount:MoneyType("CNY")})`,
  `Deadline(bill, {after:bill.startedAt,within:Hours(${x.deadlines.paymentHours})})`,
  `const payment = Confirmation(bill, ${q(saleDefs.payDef)}, {responsible:buyer,transaction:Text(),method:Text()})`,
  `const paid = Confirmation(payment, ${q(saleDefs.receiptDef)}, {responsible:seller,transaction:Text(),course:Text(),receivedAmount:MoneyType("CNY"),receivedAt:Timestamp()})`,
  `const access = Request(sale, ${q(saleDefs.accessDef)}, {responsible:buyer,debtor:seller,basedOn:paid,id:Id(),orderNumber:Text(),account:Text()})`,
  `Deadline(access, {after:paid.receivedAt,within:Minutes(${x.deadlines.accessMinutesAfterReceipt})})`,
  `Confirmation(access, ${q(saleDefs.openedDef)}, {responsible:seller,account:Text()})`,
  `const topupDue = Request(sale, ${q(saleDefs.topupDueDef)}, {responsible:buyer,debtor:seller,id:Id(),account:Text()})`,
  `const topup = Confirmation(topupDue, ${q(saleDefs.topupDef)}, {responsible:seller,amount:MoneyType("CNY"),account:Text()})`,
  `const wallet = Request(sale, ${q(saleDefs.walletDef)}, {responsible:buyer,debtor:seller,id:Id(),debited:MoneyType("CNY")})`,
  `Reference(wallet, paid)`,
  `Reference(wallet, topup)`,
  `Confirmation(wallet, "余额实扣核对签收", {responsible:seller})`,
);

export const editorialDefinitions = lines(
  `const c = Context(${q(editorial)}, {kind:"contract"})`,
  `const buyer = Role(c, ${q(commissioning)}, {kind:"party"})`,
  `const seller = Role(c, ${q(writer)}, {kind:"party"})`,
  `Assign(FindParty(${q(x.platform)}), buyer)`,
  `Assign(FindParty(${q(x.author)}), seller)`,
  `const terms = Contract(c, ${q(articleDefs.termsDef)}, {buyer:buyer,seller:seller,subject:FindProduct(${q(x.course.title)})})`,
  `const registration = Request(terms, ${q(articleDefs.termsRequest)}, {responsible:buyer,debtor:seller,id:Id()})`,
  `const agreement = Confirmation(registration, ${q(articleDefs.termsFactDef)}, {responsible:seller,course:Text(),royaltyRate:Integer(),plannedArticles:Integer(),deliveryDays:Integer(),settlementDays:Integer(),penalty:MoneyType("CNY")})`,
  `const advanceDue = Request(terms, ${q(articleDefs.advanceDueDef)}, {responsible:seller,debtor:buyer,id:Id(),amount:MoneyType("CNY")})`,
  `const advance = Confirmation(advanceDue, ${q(articleDefs.advanceDef)}, {responsible:buyer,remaining:MoneyType("CNY")})`,
  `const commission = Request(terms, ${q(articleDefs.commissionDef)}, {responsible:buyer,debtor:seller,id:Id(),count:Integer()})`,
  `const drafts = Confirmation(commission, ${q(articleDefs.draftsDef)}, {responsible:seller,count:Integer()})`,
  `Confirmation(drafts, ${q(articleDefs.launchDef)}, {responsible:buyer,reserve:Integer()})`,
  `const goal = Request(terms, ${q(articleDefs.goalsDef)}, {responsible:buyer,debtor:seller,id:Id(),article:Text(),outline:Text()})`,
  `const review = Confirmation(goal, ${q(articleDefs.reviewDef)}, {responsible:seller,decision:Text()})`,
  `const fourthDue = Request(terms, ${q(articleDefs.fourthDueDef)}, {responsible:buyer,debtor:seller,id:Id()})`,
  `const fourth = Confirmation(fourthDue, ${q(articleDefs.fourthDef)}, {responsible:seller,article:Text()})`,
  `const weekly = Request(terms, ${q(articleDefs.weeklyDef)}, {responsible:buyer,debtor:seller,id:Id(),fourthComplete:Bool(),outlineComplete:Bool()})`,
  `Reference(weekly, review)`,
  `Reference(weekly, fourth)`,
  `Confirmation(weekly, "周检结果签收", {responsible:seller})`,
);

export const royaltyDefinitions = lines(
  lookup(
    editorial,
    commissioning,
    writer,
    articleDefsSubset('termsDef', 'termsFactDef', 'advanceDef'),
  ),
  `const receipt = ${evidence(ctx(sales), saleDefs.receiptDef)}`,
  `const settlement = Request(termsDef, ${q(articleDefs.royaltyDueDef)}, {responsible:seller,debtor:buyer,id:Id(),revenue:MoneyType("CNY"),earned:MoneyType("CNY"),offset:MoneyType("CNY"),payable:MoneyType("CNY"),carry:MoneyType("CNY")})`,
  `Reference(settlement, termsFactDef)`,
  `Reference(settlement, advanceDef)`,
  `Confirmation(settlement, ${q(articleDefs.remittanceDef)}, {responsible:buyer,amount:MoneyType("CNY"),reference:Text()})`,
  `const receipts = Collection(receipt)`,
  `Require("交易唯一", {kind:"precondition",event:"before_write",subject:settlement}, Unique(receipts, "transaction"))`,
  `Require("同课实收", {kind:"precondition",event:"before_write",subject:settlement}, SameCourse(receipts, termsFactDef.course))`,
  `Require("到账确认", {kind:"precondition",event:"before_write",subject:settlement}, AllConfirmed(receipts))`,
  `const revenue = Sum(receipts, "receivedAmount")`,
  `const earned = Percentage(revenue, termsFactDef.royaltyRate)`,
  `const offset = Min(earned, advanceDef.remaining)`,
  `Derive(settlement.revenue, revenue)`,
  `Derive(settlement.earned, earned)`,
  `Derive(settlement.offset, offset)`,
  `Derive(settlement.payable, earned - offset)`,
  `Derive(settlement.carry, advanceDef.remaining - offset)`,
);

function articleDefsSubset(...names: (keyof typeof articleDefs)[]) {
  return Object.fromEntries(names.map((name) => [name, articleDefs[name]]));
}
function saleDefsSubset(...names: (keyof typeof saleDefs)[]) {
  return Object.fromEntries(names.map((name) => [name, saleDefs[name]]));
}

export const purchaseStory = '购课：账单到开通';
export const agreementStory = '作者签约与预付';
export const walletStory = '余额扣款及充值区分';
export const alternativeStory = '断更支线原始购课';
export const editorialStory = '发布及本周目标核对';
export const interruptionStory = '迟交、断更、下架';
export const refundStory = '读者原路退款及复上架资格';
export const compensationStory = '作者赔付（不先于退款）';
export const royaltyStory = '两笔实际实收结算';
export const singleStory = '仅一笔实收的结算推演';
export const pitchContext = '试写与合审';
export const pitchStory = '退回初稿后重新提交三篇';
export const pitchDefinitions = lines(
  `const c = Context(${q(pitchContext)}, {kind:"pre_contract"})`,
  `const platform = Role(c, ${q(commissioning)}, {kind:"party"})`,
  `const author = Role(c, "试写作者", {kind:"party"})`,
  `Assign(FindParty(${q(x.platform)}), platform)`,
  `Assign(FindParty(${q(x.author)}), author)`,
  `const pitch = Channel(c, "试写投稿", {kind:"rfp",responsible:author,subjectMatter:"service",id:Id(),count:Integer(),revised:Bool()})`,
  `const review = Channel(c, "合审评议", {kind:"proposal",responsible:platform,subjectMatter:"service",id:Id(),decision:Text()})`,
  `Reference(review, pitch)`,
);
export const pitchProgram = lines(
  lookup(pitchContext, '试写作者', commissioning, {
    pitchDef: '试写投稿',
    reviewDef: '合审评议',
  }),
  story(pitchStory),
  perform('first', 'pitchDef', 'buyer', '提交第一篇试写', t.firstPitch, {
    expiredAt: t.returnedPitch,
    count: x.pitch.first.submitted,
    revised: false,
  }),
  perform(
    'returned',
    'reviewDef',
    'seller',
    '退回修改',
    t.returnedPitch,
    { expiredAt: t.secondPitch, decision: x.pitch.first.decision },
    ['first'],
  ),
  perform('three', 'pitchDef', 'buyer', '重提大纲及三篇', t.secondPitch, {
    expiredAt: t.acceptedPitch,
    count: x.pitch.second.total,
    revised: x.pitch.second.outlineRevised,
  }),
  perform(
    'accepted',
    'reviewDef',
    'seller',
    '三篇合审通过',
    t.acceptedPitch,
    { expiredAt: t.agreement, decision: x.pitch.second.decision },
    ['three'],
  ),
);

type Sale = {
  order: string;
  account: string;
  method: string;
  billed: string;
  transaction: string;
  received: number;
  paidAt: string;
  openedAt: string;
};
const a: Sale = x.sales.A;
const b: Sale = x.sales.B;
const alt = x.alternative;
const cSale: Sale = {
  ...alt,
  billed: t.alternativeBilled,
  paidAt: t.alternativePaid,
  openedAt: t.alternativeOpened,
};
const event = (sale: Sale) => ({
  order: {
    asOf: sale.billed,
    values: {
      orderNumber: sale.order,
      account: sale.account,
      course: x.course.id,
      method: sale.method,
      amount: cny(x.course.price),
    },
  },
  payment: {
    asOf: sale.paidAt,
    values: { transaction: sale.transaction, method: sale.method },
  },
  receipt: {
    asOf: sale.paidAt,
    values: {
      transaction: sale.transaction,
      course: x.course.id,
      receivedAmount: cny(sale.received),
      receivedAt: sale.paidAt,
    },
  },
  access: {
    asOf: sale.paidAt,
    values: { orderNumber: sale.order, account: sale.account },
  },
  opened: { asOf: sale.openedAt, values: { account: sale.account } },
});
const opening = lookup(
  sales,
  salesBuyer,
  salesSeller,
  saleDefsSubset(
    'sale',
    'billDef',
    'payDef',
    'receiptDef',
    'accessDef',
    'openedDef',
  ),
);
function purchase(
  title: string,
  key: string,
  sale: Sale,
  stage: 'order' | 'open' | 'all',
) {
  const e = event(sale);
  const start = lines(
    story(title),
    perform('purchase', 'sale', 'buyer', '签购', sale.billed, {}, [], 'seller'),
    perform(
      'order',
      'billDef',
      'seller',
      '出具账单',
      sale.billed,
      e.order.values,
      ['purchase'],
    ),
    assemble(key),
  );
  const finish = lines(
    perform(
      'payment',
      'payDef',
      'buyer',
      '提供付款指令',
      sale.paidAt,
      e.payment.values,
      [step('st', 'order')],
    ),
    perform(
      'receipt',
      'receiptDef',
      'seller',
      '核实实际收款',
      sale.paidAt,
      e.receipt.values,
      ['payment'],
    ),
    perform(
      'access',
      'accessDef',
      'buyer',
      '申请开通',
      sale.paidAt,
      e.access.values,
      [step('st', 'purchase'), 'receipt'],
    ),
    perform(
      'opened',
      'openedDef',
      'seller',
      '开通原账号',
      sale.openedAt,
      e.opened.values,
      ['access'],
    ),
    expose('receipt', 'opened'),
  );
  return lines(
    opening,
    stage === 'open' ? `const st = ${s(title)}` : start,
    stage === 'order' ? '' : finish,
  );
}
export const mobileOrderProgram = purchase(
  purchaseStory,
  'mobile_purchase',
  a,
  'order',
);
export const mobileOpeningProgram = purchase(
  purchaseStory,
  'mobile_purchase',
  a,
  'open',
);
export const mobileProgram = purchase(
  purchaseStory,
  'mobile_purchase',
  a,
  'all',
);
export const alternativeProgram = purchase(
  alternativeStory,
  'alternative_purchase',
  cSale,
  'all',
);

function bindSale(alias: string, sale: Sale, through?: 'receipt') {
  const events = event(sale);
  const steps = {
    purchase: `{asOf:${q(sale.billed)}}`,
    ...Object.fromEntries(
      Object.entries(events)
        .filter(
          ([id]) =>
            through !== 'receipt' ||
            ['order', 'payment', 'receipt'].includes(id),
        )
        .map(([id, data]) => [
          id,
          `{asOf:${q(data.asOf)},values:${fields(data.values)}}`,
        ]),
    ),
  };
  return `Use(j, ${alias}Story, {at:${q(alias)}${through ? `,through:${step(`${alias}Story`, through)}` : ''},overrides:{steps:${record(steps)}}})`;
}
const topupStory = '历史余额充值';
export const topupProgram = lines(
  lookup(
    sales,
    salesBuyer,
    salesSeller,
    saleDefsSubset('sale', 'topupDueDef', 'topupDef'),
  ),
  story(topupStory),
  perform(
    'balance',
    'sale',
    'buyer',
    '登记购课余额账户',
    t.walletTopUp,
    {},
    [],
    'seller',
  ),
  perform(
    'topup_due',
    'topupDueDef',
    'buyer',
    '申请余额充值',
    t.walletTopUp,
    { account: b.account, expiredAt: b.billed },
    ['balance'],
  ),
  perform(
    'topup',
    'topupDef',
    'seller',
    '历史充值到账（不是本次购课）',
    t.walletTopUp,
    { amount: cny(x.sales.B.priorTopUp), account: b.account },
    ['topup_due'],
  ),
);
export const walletProgram = lines(
  lookup(sales, salesBuyer, salesSeller, saleDefsSubset('walletDef')),
  story(walletStory),
  use('balance', topupStory),
  use('wallet', purchaseStory),
  perform(
    'wallet_check',
    'walletDef',
    'buyer',
    '核对原订单余额实扣',
    b.openedAt,
    { expiredAt: b.openedAt },
    [step('wallet', 'receipt'), step('balance', 'topup')],
  ),
  assemble('wallet_purchase'),
  bindSale('wallet', b),
);

export const agreementProgram = lines(
  lookup(
    editorial,
    commissioning,
    writer,
    articleDefsSubset(
      'termsDef',
      'termsRequest',
      'termsFactDef',
      'advanceDueDef',
      'advanceDef',
    ),
  ),
  story(agreementStory),
  perform(
    'signed',
    'termsDef',
    'buyer',
    '与作者正式签约',
    t.agreement,
    {},
    [],
    'seller',
  ),
  perform(
    'register',
    'termsRequest',
    'buyer',
    '登记正式签约条款',
    t.agreement,
    { expiredAt: t.advance },
    ['signed'],
  ),
  perform(
    'agreement',
    'termsFactDef',
    'seller',
    '确认双方签约条款',
    t.agreement,
    {
      course: x.course.id,
      royaltyRate: x.agreement.royaltyBasisPoints,
      plannedArticles: x.agreement.plannedArticles,
      deliveryDays: x.agreement.deliveryDays,
      settlementDays: x.agreement.settlementDays,
      penalty: cny(x.agreement.penalty),
    },
    ['register'],
  ),
  perform(
    'advance_due',
    'advanceDueDef',
    'seller',
    '请付约定预付款',
    t.agreement,
    {
      amount: cny(x.agreement.advancePaid),
      expiredAt: x.obligationDeadlines.advance,
    },
    ['signed', 'agreement'],
  ),
  perform(
    'advance',
    'advanceDef',
    'buyer',
    '登记预付实际到账',
    t.advance,
    { remaining: cny(x.agreement.advancePaid) },
    ['advance_due'],
  ),
  expose('agreement', 'advance'),
);

export const weekProgram = lines(
  lookup(
    editorial,
    commissioning,
    writer,
    articleDefsSubset(
      'commissionDef',
      'draftsDef',
      'launchDef',
      'goalsDef',
      'reviewDef',
      'fourthDueDef',
      'fourthDef',
      'weeklyDef',
    ),
  ),
  story(editorialStory),
  use('terms', agreementStory),
  perform(
    'commission',
    'commissionDef',
    'buyer',
    '约首批三篇',
    t.commissionedFirstThree,
    { count: 3, expiredAt: t.firstThreeReceivedBy },
    [step('terms', 'signed')],
  ),
  perform(
    'drafts',
    'draftsDef',
    'seller',
    '接收三篇备稿',
    t.firstThreeReceivedBy,
    { count: 3 },
    ['commission'],
  ),
  perform(
    'launch',
    'launchDef',
    'buyer',
    '发布首讲并留存备稿',
    x.publishing.launch,
    { reserve: x.publishing.reserveAtLaunch },
    ['drafts'],
  ),
  perform(
    'targets_draft',
    'goalsDef',
    'buyer',
    '报审目标初稿',
    t.initialWeeklyReview,
    {
      article: x.weeklyReview.goals[0],
      outline: x.weeklyReview.goals[1],
      expiredAt: t.revisedWeeklyReview,
    },
    [step('terms', 'signed')],
  ),
  perform(
    'returned',
    'reviewDef',
    'seller',
    '退回目标初稿',
    t.initialWeeklyReview,
    { decision: x.weeklyReview.initialDecision },
    ['targets_draft'],
  ),
  perform(
    'targets_final',
    'goalsDef',
    'buyer',
    '重报周检目标',
    t.revisedWeeklyReview,
    {
      article: x.weeklyReview.goals[0],
      outline: x.weeklyReview.goals[1],
      expiredAt: t.weeklyCheck,
    },
    [step('terms', 'signed')],
  ),
  perform(
    'approved',
    'reviewDef',
    'seller',
    '审定重报目标',
    t.revisedWeeklyReview,
    { decision: x.weeklyReview.revisedDecision },
    ['targets_final'],
  ),
  perform(
    'fourth_due',
    'fourthDueDef',
    'buyer',
    '约第四讲',
    t.fourthCommissioned,
    { expiredAt: t.fourthReceived },
    [step('terms', 'signed'), 'launch'],
  ),
  perform(
    'fourth',
    'fourthDef',
    'seller',
    '收到第四讲原稿',
    t.fourthReceived,
    { article: x.weeklyReview.received[0] },
    ['fourth_due'],
  ),
  perform(
    'weekly',
    'weeklyDef',
    'buyer',
    '按审定目标核对原稿',
    t.weeklyCheck,
    { expiredAt: t.weeklyCheck },
    [step('terms', 'signed'), 'approved', 'fourth'],
  ),
  assemble('editorial_week'),
);

export function royaltyProgram(single: boolean) {
  return lines(
    lookup(
      editorial,
      commissioning,
      writer,
      articleDefsSubset('royaltyDueDef'),
    ),
    story(single ? singleStory : royaltyStory),
    use('terms', agreementStory),
    use('mobile', purchaseStory, 'receipt'),
    single ? '' : use('wallet', purchaseStory, 'receipt'),
    perform(
      'settlement',
      'royaltyDueDef',
      'seller',
      '计算同期实收稿酬',
      t.settlement,
      { expiredAt: x.obligationDeadlines.royalty },
      [
        step('terms', 'agreement'),
        step('terms', 'advance'),
        step('mobile', 'receipt'),
        ...(single ? [] : [step('wallet', 'receipt')]),
      ],
    ),
    expose('settlement'),
    assemble(single ? 'one_receipt' : 'two_receipts'),
    single ? '' : bindSale('wallet', b, 'receipt'),
  );
}

export const remittanceProgram = lines(
  lookup(editorial, commissioning, writer, articleDefsSubset('remittanceDef')),
  `const st = ${s(royaltyStory)}`,
  perform(
    'remittance',
    'remittanceDef',
    'buyer',
    '看到作者实际打款回单',
    t.remittance,
    { amount: cny(x.remittance.amount), reference: x.remittance.reference },
    [step('st', 'settlement')],
  ),
  expose('remittance'),
);

export const interruptionDefinitions = lines(
  lookup(
    editorial,
    commissioning,
    writer,
    articleDefsSubset('termsDef', 'fourthDef'),
  ),
  `const update = Request(termsDef, ${q(articleDefs.updateDueDef)}, {responsible:buyer,debtor:seller,id:Id()})`,
  `const bridge = Request(termsDef, ${q(articleDefs.bridgeDef)}, {responsible:buyer,debtor:seller,id:Id(),available:Bool(),interrupted:Bool()})`,
  `Reference(bridge, update)`,
  `Reference(bridge, fourthDef)`,
  `Confirmation(update, "第五讲原稿回执", {responsible:seller})`,
  `Confirmation(bridge, "备稿维持更新核查签收", {responsible:seller})`,
  `const check = Request(termsDef, ${q(articleDefs.checkDef)}, {responsible:buyer,debtor:seller,id:Id(),available:Bool(),interrupted:Bool()})`,
  `Reference(check, update)`,
  `Confirmation(check, "断更核查签收", {responsible:seller})`,
  `const take = Request(termsDef, ${q(articleDefs.takedownDueDef)}, {responsible:seller,debtor:buyer,id:Id()})`,
  `Reference(take, check)`,
  `Confirmation(take, ${q(articleDefs.takedownDef)}, {responsible:buyer})`,
);
export const refundDefinitions = lines(
  lookup(
    sales,
    salesBuyer,
    salesSeller,
    saleDefsSubset('sale', 'billDef', 'receiptDef'),
  ),
  `const taken = ${evidence(ctx(editorial), articleDefs.takedownDef)}`,
  `const due = Request(sale, ${q(saleDefs.refundDueDef)}, {responsible:buyer,debtor:seller,id:Id(),amount:MoneyType("CNY")})`,
  `Reference(due, taken)`,
  `Reference(due, receiptDef)`,
  `const refund = Confirmation(due, ${q(saleDefs.refundDef)}, {responsible:seller,reference:Text(),amount:MoneyType("CNY"),destination:Text()})`,
  `const check = Request(sale, ${q(saleDefs.eligibilityDef)}, {responsible:buyer,debtor:seller,id:Id(),account:Text(),course:Text(),relisted:Bool(),cancelled:Bool(),waived:Bool()})`,
  `Reference(check,billDef)`,
  `Reference(check,refund)`,
  `Confirmation(check, "复上架资格核验签收", {responsible:seller})`,
);
export const compensationDefinitions = lines(
  lookup(
    editorial,
    commissioning,
    writer,
    articleDefsSubset('termsDef', 'takedownDef'),
  ),
  `const refunded = ${evidence(ctx(sales), saleDefs.refundDef)}`,
  `const due = Request(termsDef, ${q(articleDefs.compensationDueDef)}, {responsible:buyer,debtor:seller,id:Id(),amount:MoneyType("CNY")})`,
  `Reference(due,takedownDef)`,
  `Reference(due,refunded)`,
  `Confirmation(due, ${q(articleDefs.compensationDef)}, {responsible:seller,amount:MoneyType("CNY")})`,
);
export const interruptionProgram = lines(
  lookup(
    editorial,
    commissioning,
    writer,
    articleDefsSubset(
      'updateDueDef',
      'bridgeDef',
      'checkDef',
      'takedownDueDef',
      'takedownDef',
    ),
  ),
  story(interruptionStory),
  use('week', editorialStory, 'fourth'),
  perform(
    'fifth_due',
    'updateDueDef',
    'buyer',
    '约定第五讲交稿',
    t.fourthReceived,
    { expiredAt: t.fifthDue },
    [step('week', 'fourth')],
  ),
  perform(
    'bridge',
    'bridgeDef',
    'buyer',
    '检查备稿能否按时更新',
    t.fifthDue,
    { expiredAt: t.missedUpdate, available: alt.fourthBridged },
    ['fifth_due', step('week', 'fourth')],
  ),
  perform(
    'missed',
    'checkDef',
    'buyer',
    '核查次周未更新且备稿已用',
    t.missedUpdate,
    { expiredAt: t.takenDown, available: false },
    ['fifth_due', 'bridge'],
  ),
  perform(
    'takedown_due',
    'takedownDueDef',
    'seller',
    '根据断更记录确认下架义务',
    t.takenDown,
    { expiredAt: t.refund },
    ['missed'],
  ),
  perform('takedown', 'takedownDef', 'buyer', '记录实际下架', t.takenDown, {}, [
    'takedown_due',
  ]),
  assemble('interruption_claim'),
);
export const refundProgram = lines(
  lookup(
    sales,
    salesBuyer,
    salesSeller,
    saleDefsSubset('refundDueDef', 'refundDef', 'eligibilityDef'),
  ),
  story(refundStory),
  use('original', alternativeStory),
  use('update', interruptionStory),
  perform(
    'refund_due',
    'refundDueDef',
    'buyer',
    '原单退款义务',
    t.takenDown,
    { expiredAt: x.obligationDeadlines.refund, amount: cny(alt.received) },
    [
      step('original', 'purchase'),
      step('original', 'receipt'),
      step('update', 'takedown'),
    ],
  ),
  perform(
    'refund',
    'refundDef',
    'seller',
    '确认原路实退',
    t.refund,
    {
      reference: alt.refundReference,
      amount: cny(alt.refunded),
      destination: alt.refundDestination,
    },
    ['refund_due'],
  ),
  perform(
    'eligibility',
    'eligibilityDef',
    'buyer',
    '核验复上架免付，不开通',
    t.relistInquiry,
    {
      expiredAt: t.relistInquiry,
      account: alt.account,
      course: alt.course,
      relisted: alt.relistOnly,
      cancelled: !alt.eligible,
    },
    ['refund', step('original', 'order')],
  ),
  assemble('refund_and_eligibility'),
);
const audits = {
  advance: {
    audit: articleDefs.advanceAuditDef,
    due: articleDefs.advanceDueDef,
    source: agreementStory,
    dueStep: 'advance_due',
    receipt: 'advance',
    asOf: t.advance,
    context: editorial,
  },
  royalty: {
    audit: articleDefs.royaltyAuditDef,
    due: articleDefs.royaltyDueDef,
    source: royaltyStory,
    dueStep: 'settlement',
    receipt: 'remittance',
    asOf: t.remittance,
    context: editorial,
  },
  refund: {
    audit: saleDefs.refundAuditDef,
    due: saleDefs.refundDueDef,
    source: refundStory,
    dueStep: 'refund_due',
    receipt: 'refund',
    asOf: t.refund,
    context: sales,
  },
  compensation: {
    audit: articleDefs.compensationAuditDef,
    due: articleDefs.compensationDueDef,
    source: compensationStory,
    dueStep: 'compensation_due',
    receipt: 'compensation',
    asOf: t.compensation,
    context: editorial,
  },
} as const;
export type Obligation = keyof typeof audits;
export const obligations = Object.keys(audits) as Obligation[];
export const auditTitle = (key: Obligation) => audits[key].audit;
export const auditDefinitions = Object.values(audits).map(
  ({ context, audit, due }) => {
    const atSales = context === sales;
    return lines(
      lookup(
        context,
        atSales ? salesBuyer : commissioning,
        atSales ? salesSeller : writer,
        { contract: atSales ? saleDefs.sale : articleDefs.termsDef, due },
      ),
      `const audit = Request(contract, ${q(audit)}, {responsible:buyer,debtor:seller,id:Id(),breached:Bool(),settled:Bool()})`,
      `Reference(audit,due)`,
      `Confirmation(audit, ${q(`${audit}签收`)}, {responsible:seller})`,
    );
  },
);
export function auditProgram(key: Obligation) {
  const { audit, dueStep, receipt, source, asOf, context } = audits[key];
  const atSales = context === sales;
  const actualSettlement = key === 'royalty';
  const from = actualSettlement ? 'st' : 'obligation';
  return lines(
    lookup(
      context,
      atSales ? salesBuyer : commissioning,
      atSales ? salesSeller : writer,
      { auditDef: audit },
    ),
    actualSettlement ? `const st = ${s(source)}` : story(audit),
    actualSettlement ? '' : use('obligation', source, receipt),
    perform(
      'audit',
      'auditDef',
      'buyer',
      '核对原义务是否欠款',
      asOf,
      { expiredAt: x.obligationDeadlines[key] },
      [step(from, dueStep), step(from, receipt)],
    ),
  );
}

export const compensationProgram = lines(
  lookup(
    editorial,
    commissioning,
    writer,
    articleDefsSubset('compensationDueDef', 'compensationDef'),
  ),
  story(compensationStory),
  use('returned', refundStory, 'refund'),
  perform(
    'compensation_due',
    'compensationDueDef',
    'buyer',
    '发出作者赔付义务',
    t.refund,
    {
      expiredAt: x.obligationDeadlines.compensation,
      amount: cny(x.agreement.penalty),
    },
    [step('returned', 'refund')],
  ),
  perform(
    'compensation',
    'compensationDef',
    'seller',
    '确认作者实际赔付',
    t.compensation,
    { amount: cny(alt.compensationReceived) },
    ['compensation_due'],
  ),
  assemble('compensation_after_refund'),
);
