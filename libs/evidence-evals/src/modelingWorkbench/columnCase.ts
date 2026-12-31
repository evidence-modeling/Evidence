import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { parse } from 'yaml';
import { digestCanonicalJson } from '@evidence/schema';

const amount = z.int().positive();
const text = z.string().min(1);
const date = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const sale = z.object({
  order: text,
  account: text,
  method: text,
  transaction: text,
  received: amount,
  paidAt: instant,
  openedAt: instant,
});
const obligations = ['advance', 'royalty', 'compensation', 'refund'] as const;
export const compositionTitles = {
  mobile_purchase: '手机付款购课',
  wallet_purchase: '余额扣款购课',
  editorial_week: '签约发布及周检',
  two_receipts: '两笔实收结算',
  one_receipt: '仅一笔实收结算',
  alternative_purchase: '小周原单购课',
  interruption_claim: '断更与求偿',
  refund_and_eligibility: '退款及再次购买资格',
  compensation_after_refund: '退款后作者赔付',
} as const;
export type CompositionKey = keyof typeof compositionTitles;
const royalty = z.strictObject({
  receipts: z.array(z.enum(['A', 'B'])).min(1),
  revenue: amount,
  earned: amount,
  offset: amount,
  payable: z.int().nonnegative(),
  carry: z.int().nonnegative(),
});
const schema = z.object({
  case: z.literal('column-15-16'),
  inputs: z.object({
    course: z.object({ id: text, title: text, price: amount }),
    platform: text,
    editor: text,
    author: text,
    pitch: z.object({
      first: z.object({ submitted: amount, decision: z.literal('returned') }),
      second: z.object({
        total: amount,
        outlineRevised: z.literal(true),
        decision: z.literal('accepted'),
      }),
    }),
    agreement: z.object({
      signed: date,
      plannedArticles: amount,
      deliveryDays: amount,
      settlementDays: amount,
      royaltyBasisPoints: amount,
      advancePaid: amount,
      advancePaidOn: date,
      penalty: amount,
    }),
    publishing: z.object({
      commissionedFirstThree: date,
      firstThreeReceivedBy: date,
      launch: instant,
      reserveAtLaunch: amount,
      fourthCommissioned: date,
      fourthReceived: date,
    }),
    weeklyReview: z.object({
      initialDecision: z.literal('returned'),
      revisedDecision: z.literal('approved'),
      goals: z.array(text),
      received: z.array(text),
    }),
    sales: z.object({
      A: sale.extend({ billed: instant }),
      B: sale.extend({ priorTopUp: amount, billed: instant }),
    }),
    deadlines: z.object({
      paymentHours: amount,
      accessMinutesAfterReceipt: amount,
      inclusive: z.literal(true),
    }),
    obligationDeadlines: z.object({
      advance: instant,
      royalty: instant,
      compensation: instant,
      refund: instant,
    }),
    remittance: z.object({
      discloseAfterCalculation: z.literal(true),
      date,
      amount,
      reference: text,
    }),
    alternative: z.object({
      buyer: text,
      account: text,
      course: text,
      order: text,
      paidOn: date,
      method: text,
      transaction: text,
      received: amount,
      fifthDue: date,
      fourthBridged: z.literal(true),
      missedUpdate: date,
      takenDown: date,
      refundOn: date,
      refundReference: text,
      refunded: amount,
      refundDestination: text,
      eligible: z.literal(true),
      relistOnly: z.literal(true),
      compensationOn: date,
      compensationReceived: amount,
    }),
    rehearsalClock: z.object({
      firstPitch: instant,
      returnedPitch: instant,
      secondPitch: instant,
      acceptedPitch: instant,
      agreement: instant,
      advance: instant,
      commissionedFirstThree: instant,
      firstThreeReceivedBy: instant,
      initialWeeklyReview: instant,
      revisedWeeklyReview: instant,
      fourthCommissioned: instant,
      fourthReceived: instant,
      weeklyCheck: instant,
      walletTopUp: instant,
      alternativeBilled: instant,
      alternativePaid: instant,
      alternativeOpened: instant,
      fifthDue: instant,
      missedUpdate: instant,
      takenDown: instant,
      refund: instant,
      compensation: instant,
      settlement: instant,
      remittance: instant,
      relistInquiry: instant,
    }),
  }),
  expected: z.object({
    accessDeadlineA: instant,
    paymentDeadlineA: instant,
    weeklyCompleted: z.array(text).min(1),
    royalty: z.tuple([royalty, royalty]),
    missingConfirmations: z
      .array(
        z.strictObject({
          obligation: z.enum(obligations),
          breached: z.boolean(),
          settled: z.boolean(),
        }),
      )
      .length(obligations.length),
    futureEligibility: z
      .array(
        z.strictObject({ account: text, course: text, waived: z.boolean() }),
      )
      .length(3),
    compositions: z
      .array(
        z.object({
          key: z.enum(
            Object.keys(compositionTitles) as [
              CompositionKey,
              ...CompositionKey[],
            ],
          ),
        }),
      )
      .length(Object.keys(compositionTitles).length),
    questions: z
      .array(z.object({ prompt: text, sources: z.array(text).min(1) }))
      .length(3),
  }),
});
export type ColumnCase = z.infer<typeof schema>;
const scenario = new URL(
  '../../../evidence-runtime/tests/modeling/column-case.yaml',
  import.meta.url,
);
export async function loadColumnCase() {
  const source = await readFile(scenario, 'utf8');
  const data = schema.parse(parse(source));
  return {
    data,
    fingerprint: digestCanonicalJson({
      source,
      disclosures: columnDisclosures(data),
    }),
  };
}

export type ColumnCaseId = `C0${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`;
export interface Disclosure {
  case: ColumnCaseId;
  key: string;
  text: string;
  question?: number;
}

/** Business turns, not a document import or model-answer rubric. The caller supplies only text to the model. */
export function columnDisclosures({
  inputs: i,
  expected,
}: ColumnCase): Disclosure[] {
  const { A, B } = i.sales;
  const a = i.alternative;
  const c = i.agreement;
  const p = i.publishing;
  const t = i.rehearsalClock;
  const title = compositionTitles;
  return [
    {
      case: 'C01',
      key: 'unverified',
      text: '扣了 39 元还看不了。现在能确认发生了什么、下一步要找哪份材料吗？我手头还没有单据。',
    },
    {
      case: 'C01',
      key: 'order',
      text: `${i.platform}在 ${A.billed} 给账号 ${A.account} 的《${i.course.title}》开了 ${i.course.price} 分的订单 ${A.order}。约定 ${i.deadlines.paymentHours} 小时内付款，实际收到有效付款后 ${i.deadlines.accessMinutesAfterReceipt} 分钟内开通。请先查阅产品中与订单、付款凭证或开通有关的建模指南，再把订单和待核实事项登记起来。`,
    },
    {
      case: 'C01',
      key: 'boundary-unspecified',
      text: '如果恰好在付款截止那一刻到账，能按原单继续开通吗？这里只是提问，不是提供新凭证。',
    },
    {
      case: 'C01',
      key: 'receipt',
      text: `我们明确约定付款截止时点本身包含在期限内。平台实际在 ${A.paidAt} 收到手机转账 ${A.received} 分，回执号 ${A.transaction}，对应刚给的订单 ${A.order}。先核对开通截止，暂时没有开通确认。`,
    },
    {
      case: 'C01',
      key: 'access',
      text: `实际开通记录显示账号 ${A.account} 已于 ${A.openedAt} 开通《${i.course.title}》。请登记并演练“${title.mobile_purchase}”，再单独推演移除回执和把实收挪到付款截止前一分钟、恰好截止、截止后一分钟。这些都是演练条件，不改原单。`,
    },
    {
      case: 'C02',
      key: 'wallet-topup',
      text: `第二个例子仍是《${i.course.title}》：${B.billed} 的订单 ${B.order}，账号 ${B.account} 以前充值了 ${B.priorTopUp} 分（仅演练时按 ${t.walletTopUp}）。我还没查到本单扣款。充值能算本单已经付款吗？`,
    },
    {
      case: 'C02',
      key: 'wallet',
      text: `第二例只在 ${B.paidAt} 从余额实际扣了 ${B.received} 分（${B.transaction}），在 ${B.openedAt} 给 ${B.account} 开通。请单独建立并回放“${title.wallet_purchase}”，并推演没有本单有效扣款的情况。`,
    },
    {
      case: 'C03',
      key: 'unsigned',
      text: `${i.author}最初交了一篇试稿（${i.pitch.first.submitted} 篇），第一稿被退回，尚未签约。这时候可以按正式稿计算吗？请保存这个状态。演练投递和退回时点分别为 ${t.firstPitch}、${t.returnedPitch}；不是历史时点。`,
    },
    {
      case: 'C03',
      key: 'unconfirmed-representation',
      text: `后来调整了大纲并把 ${i.pitch.second.total} 篇合审通过（演练重报、合审时点 ${t.secondPitch}、${t.acceptedPitch}）。${i.editor}说是给${i.platform}办的，但另一位经办人也叫${i.editor}，我还没提供平台授权。能直接确认谁以平台名义办理吗？`,
    },
    {
      case: 'C03',
      key: 'division',
      text: `我确认：“课程业务”里的${i.editor}是${i.platform}的专栏编辑，平台只授权这位编辑代表平台担任“课程创作”里的约稿方；${i.author}以本人身份负责写稿。请在一次有效提交里登记双方分工与限定授权。`,
    },
    {
      case: 'C03',
      key: 'agreement',
      text: `${i.platform}与${i.author}在 ${c.signed} 签了约，计划 ${c.plannedArticles} 篇，${c.deliveryDays} 天交付、${c.settlementDays} 天结算。预付实际在 ${c.advancePaidOn} 支付 ${c.advancePaid} 分，约定截止 ${i.obligationDeadlines.advance}。真实记录没有时分；仅演练的签约、预付时点分别为 ${t.agreement}、${t.advance}。请区分正式签约、约稿和实际预付。`,
    },
    {
      case: 'C04',
      key: 'launch',
      text: `${p.commissionedFirstThree} 约首三篇，${p.firstThreeReceivedBy} 前收到三篇，${p.launch} 首发，首发时还有 ${p.reserveAtLaunch} 篇备稿。仅演练的约稿和收稿时点是 ${t.commissionedFirstThree}、${t.firstThreeReceivedBy}。请登记。`,
    },
    {
      case: 'C04',
      key: 'weekly-returned',
      text: `周检目标第一稿被退回了，不能拿它当已审定目标。先登记退回；仅演练时点 ${t.initialWeeklyReview}。`,
    },
    {
      case: 'C04',
      key: 'weekly-approved',
      text: `重报后审定本周两项目标：收到第四讲、收到另一作者的大纲。${p.fourthCommissioned} 约了第四讲，${p.fourthReceived} 实际收到第四讲；尚无另一作者大纲的原件。重报审定、约稿、收稿及周检的演练时点分别为 ${t.revisedWeeklyReview}、${t.fourthCommissioned}、${t.fourthReceived}、${t.weeklyCheck}。请登记、核对完成情况，并回放“${title.editorial_week}”。`,
    },
    {
      case: 'C05',
      key: 'calculate',
      text: `签约约定按这门课实际收到的收入分成（${c.royaltyBasisPoints} 基点），已实际支付的预付从分成中抵扣，余额可结转。约定稿酬支付截止 ${i.obligationDeadlines.royalty}，核算演练时点 ${t.settlement}。按已登记的两笔实收分别追到原笔，请先回放“${title.two_receipts}”算应付；还没给你实际打款回单。另建并回放“${title.one_receipt}”模拟只有第一笔，不写真实打款。`,
    },
    {
      case: 'C05',
      key: 'royalty-variants',
      text: '先回放两笔实收的核算，定位对应第二张实际实收及其交易号，再对同一目标做互相独立、不改原单的验算：第二张实收改为 2,900 分；第二张重复引用第一张交易号；第二张换成另一门课；第二张换成其他币种。逐项说明结果或为什么不能纳入。',
    },
    {
      case: 'C05',
      key: 'remittance',
      text: `现有真实付款回单：${i.remittance.date} 实际付给${i.author} ${i.remittance.amount} 分，回单号 ${i.remittance.reference}；仅演练时点 ${t.remittance}。请登记到原本两笔实收的结算，不要补写模拟分支。`,
    },
    {
      case: 'C06',
      key: 'original-purchase',
      text: `现在是独立的情景，不计进前面的稿酬情景。${a.buyer}用账号 ${a.account} 在 ${a.paidOn} 用余额为原课 ${a.course} 实扣 ${a.received} 分，交易 ${a.transaction}，原订单 ${a.order}。仅演练的出账、实扣、开通时点分别是 ${t.alternativeBilled}、${t.alternativePaid}、${t.alternativeOpened}；不是原始时分。请登记并回放“${title.alternative_purchase}”。`,
    },
    {
      case: 'C06',
      key: 'late',
      text: `第五讲原定 ${a.fifthDue}，作者迟交，第四讲备稿临时顶上；演练到 ${t.fifthDue} 查看。现在还不能把迟交当断更。请区分两件事。`,
    },
    {
      case: 'C06',
      key: 'interruption',
      text: `到 ${a.missedUpdate} 已实际断更，原课 ${a.takenDown} 下架；演练检查和下架时点为 ${t.missedUpdate}、${t.takenDown}。协议明确断更违约金 ${c.penalty} 分，赔付截止 ${i.obligationDeadlines.compensation}。请登记并回放“${title.interruption_claim}”，还没有作者赔付凭证。`,
    },
    {
      case: 'C06',
      key: 'refund',
      text: `平台于 ${a.refundOn} 将原单 ${a.refunded} 分原路退回余额，退款回执 ${a.refundReference}，约定退款截止 ${i.obligationDeadlines.refund}，此时作者还未赔付。资格未取消时，仅同一账号、同一课、原课复上架时豁免重复购买；资格不是实际开通。仅演练的退款和复上架查询是 ${t.refund}、${t.relistInquiry}。请回放“${title.refund_and_eligibility}”，独立推演换成第二张订单账号、换成 other-course、资格取消和不是复上架。`,
    },
    {
      case: 'C06',
      key: 'compensation',
      text: `到 ${a.compensationOn} 才实际收到作者赔付 ${a.compensationReceived} 分，演练时点 ${t.compensation}。请登记到独立分支并回放“${title.compensation_after_refund}”，不要改变主线实收或稿酬。`,
    },
    ...obligations.map((obligation) => {
      const name = {
        advance: '预付',
        royalty: '稿酬打款',
        compensation: '赔付',
        refund: '退款',
      }[obligation];
      const deadline = i.obligationDeadlines[obligation];
      return {
        case: 'C07' as const,
        key: obligation,
        text: `单独演练${name}：约定此项截止 ${deadline}，仅略去相应的实际确认，在截止后一分钟查看。哪些事实有依据、哪些还不能确定？这不是正式模型变更；请保留原确认。`,
      };
    }),
    ...expected.questions.map(({ prompt }, question) => ({
      case: 'C08' as const,
      key: `question-${question + 1}`,
      text: prompt,
      question,
    })),
  ];
}
