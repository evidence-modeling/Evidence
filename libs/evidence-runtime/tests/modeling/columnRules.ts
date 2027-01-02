import {
  articleDefs as w,
  editorial,
  inputs,
  saleDefs as s,
  sales,
} from './columnPrograms.js';

const bind = (context: string, defs: Record<string, string>) =>
  Object.entries(defs).map(
    ([name, title]) =>
      `const ${name} = FindEvidence(FindContext(${JSON.stringify(context)}), ${JSON.stringify(title)})`,
  );
const guard = (label: string, subject: string, predicate: string) =>
  `Require(${JSON.stringify(label)}, {kind:"precondition", event:"before_write", subject:${subject}}, ${predicate})`;
const join = (...lines: string[]) => lines.join('\n');
const cutoff = inputs.deadlines.inclusive ? 'LessOrEqual' : 'LessThan';

export const saleRules = join(
  ...bind(sales, {
    order: s.billDef,
    payment: s.payDef,
    receipt: s.receiptDef,
    access: s.accessDef,
    opened: s.openedDef,
    recharge: s.topupDef,
    wallet: s.walletDef,
  }),
  guard(
    '付款须在原单期限内且支付方式一致',
    'payment',
    `And(GreaterOrEqual(Clock(), order.startedAt), And(${cutoff}(Clock(), order.expiredAt), Equal(payment.method, order.method)))`,
  ),
  guard(
    '回执交易号与付款原单一致',
    'receipt',
    'Equal(receipt.transaction, payment.transaction)',
  ),
  guard(
    '开通申请须关联原单实收及账号',
    'access',
    'And(Equal(access.account, order.account), GreaterOrEqual(receipt.receivedAt, order.startedAt))',
  ),
  guard(
    '开通期限和账号匹配',
    'opened',
    `And(${cutoff}(Clock(), access.expiredAt), Equal(opened.account, access.account))`,
  ),
  'Derive(wallet.debited, receipt.receivedAmount)',
  guard(
    '核对本单实际扣款而非充值',
    'wallet',
    'And(Equal(order.method, "balance_debit"), Equal(order.account, recharge.account))',
  ),
);

export const advanceAndWeeklyRules = join(
  ...bind(editorial, {
    owed: w.advanceDueDef,
    advance: w.advanceDef,
    weekly: w.weeklyDef,
    review: w.reviewDef,
    plan: w.goalsDef,
    manuscript: w.fourthDef,
  }),
  guard(
    '预付实际到账符合原义务',
    'advance',
    'Equal(owed.amount, advance.remaining)',
  ),
  guard('周检只依据最后审定', 'weekly', 'Equal(review.decision, "approved")'),
  'const manuscripts = Collection(manuscript)',
  'Derive(weekly.fourthComplete, AnyEqual(manuscripts, "article", plan.article))',
  'Derive(weekly.outlineComplete, AnyEqual(manuscripts, "article", plan.outline))',
);

export const remittanceRules = join(
  ...bind(editorial, {
    settlement: w.royaltyDueDef,
    remittance: w.remittanceDef,
  }),
  guard(
    '实付回单符合大于零的本期应付',
    'remittance',
    'And(Equal(settlement.payable, remittance.amount), GreaterThan(MinorUnits(settlement.payable), 0))',
  ),
);

export const interruptionAndRefundRules = join(
  ...bind(editorial, {
    bridge: w.bridgeDef,
    check: w.checkDef,
    due: w.updateDueDef,
    takedown: w.takedownDueDef,
  }),
  ...bind(sales, {
    refundDue: s.refundDueDef,
    receipt: s.receiptDef,
    refund: s.refundDef,
    eligibility: s.eligibilityDef,
    order: s.billDef,
  }),
  'Derive(bridge.interrupted, And(GreaterThan(Clock(), due.expiredAt), Not(bridge.available)))',
  'Derive(check.interrupted, And(GreaterThan(Clock(), due.expiredAt), Not(check.available)))',
  guard(
    '认定断更后才能下架，迟交本身不构成断更',
    'takedown',
    'check.interrupted',
  ),
  guard(
    '读者退款义务追溯原单实收',
    'refundDue',
    'Equal(refundDue.amount, receipt.receivedAmount)',
  ),
  guard(
    '实际退款与原路退款义务一致',
    'refund',
    'And(Equal(refundDue.amount, refund.amount), Equal(refund.destination, "original_balance"))',
  ),
  'Derive(eligibility.waived, And(And(eligibility.relisted, Not(eligibility.cancelled)), And(And(Equal(eligibility.account, order.account), Equal(eligibility.course, order.course)), Equal(refund.destination, "original_balance"))))',
);

export const compensationRules = join(
  ...bind(editorial, {
    due: w.compensationDueDef,
    compensation: w.compensationDef,
  }),
  guard(
    '作者实付赔付与赔付义务金额一致',
    'compensation',
    'Equal(due.amount, compensation.amount)',
  ),
);

export const auditRules = [
  {
    context: editorial,
    audit: w.advanceAuditDef,
    due: w.advanceDueDef,
    receipt: w.advanceDef,
  },
  {
    context: editorial,
    audit: w.royaltyAuditDef,
    due: w.royaltyDueDef,
    receipt: w.remittanceDef,
  },
  {
    context: editorial,
    audit: w.compensationAuditDef,
    due: w.compensationDueDef,
    receipt: w.compensationDef,
  },
  {
    context: sales,
    audit: s.refundAuditDef,
    due: s.refundDueDef,
    receipt: s.refundDef,
  },
].map(({ context, ...defs }) =>
  join(
    ...bind(context, defs),
    'const confirmations = Collection(receipt)',
    'Derive(audit.settled, HasAny(confirmations))',
    'Derive(audit.breached, And(GreaterThan(Clock(), due.expiredAt), Not(HasAny(confirmations))))',
  ),
);
