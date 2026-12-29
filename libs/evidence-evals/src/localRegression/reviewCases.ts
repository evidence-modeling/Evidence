import type {
  ModelingWorkbenchReview,
  ModelingWorkbenchSelection,
} from '@evidence/protocol/modeling';
import type { DomainModelDocument } from '@evidence/schema';
import { loadEvalDocument } from '../harness/evalFixtures.js';

export const liveReviewCaseIds = [
  'A18',
  'A20',
  'A21',
  'A22',
  'A23',
  'DP01',
  'SE01',
] as const;
export type ReviewCaseId = (typeof liveReviewCaseIds)[number] | 'A19';

export const directOrder = 'direct-order';
export const alternateOrder = '四件棉布询报价';
export const cooperation = '检测到交付';
export const providerJourney = '云桥代付订阅';
export const commentUpdates = {
  bill: '供货方发送本订单的货款支付申请，等待采购方付款。',
  ship: '采购方核对付款回执后，向供货方提交交付申请。',
} as const;
export const disputeId = 'purchase-bank-dispute';
export const otherDisputeId = 'purchase-date-dispute';
const pay = { storyId: directOrder, stepId: 'pay' };
const payLabel = '货款支付回执';
const bankClaim = '采购方声称银行已入账 45 元';
const initialProof = {
  stepRef: pay,
  evidenceLabel: payLabel,
  proofField: 'id',
  explanation: '找到对应的演练回执。',
};

export interface ReviewCase {
  document: DomainModelDocument;
  selection?: ModelingWorkbenchSelection;
  target?: ModelingWorkbenchReview['target'];
  mode: 'R' | 'W';
}

export async function reviewCase(id: ReviewCaseId): Promise<ReviewCase> {
  if (id === 'A23') return { document: await loadEvalDocument({}), mode: 'W' };
  if (id === 'SE01')
    return {
      document: await loadEvalDocument({ fixture: 'subscription' }),
      mode: 'W',
      selection: { flowId: 'journey-subscribe-prepaid' },
      target: {
        kind: 'variation',
        variationKind: 'roleify_and_invert_dependency',
      },
    };
  const document = await loadEvalDocument({ fixture: 'agreement' });
  const selection = { flowId: directOrder };
  if (id === 'A18')
    return {
      document,
      mode: 'W',
      selection,
      target: {
        kind: 'comments',
        comments: Object.entries(commentUpdates).map(([stepId, comment]) => ({
          storyId: directOrder,
          stepId,
          comment: `将本步骤的旁白改为「${comment}」`,
        })),
      },
    };
  if (id === 'A19' || id === 'A22')
    return {
      document,
      mode: 'W',
      selection,
      target: { kind: 'variation', variationKind: 'pre_contract' },
    };
  const payStep = document.stories
    .find(({ id }) => id === directOrder)!
    .steps.find(({ id }) => id === 'pay')!;
  payStep.provenance = 'simulation';
  const paySelection = { ...selection, stepRef: `${directOrder}#pay` };
  if (id === 'A20')
    return {
      document,
      mode: 'R',
      selection: paySelection,
      target: {
        kind: 'field',
        entityId: payStep.workObjectRef,
        fieldName: 'paid_minor',
      },
    };
  if (id === 'DP01')
    return {
      document,
      mode: 'W',
      selection: paySelection,
      target: {
        kind: 'field',
        entityId: payStep.workObjectRef,
        fieldName: 'paid_minor',
        challenge: true,
      },
    };
  document.disputes = [
    {
      type: 'dispute_playback',
      id: otherDisputeId,
      title: '款项入账日期争议',
      challengerRole: '采购方',
      claim: '采购方声称付款当日就已入账',
      fieldTarget: { targetStepRef: pay, fieldName: 'paid_minor' },
      evidenceChain: [initialProof],
      verdict: '演练回执不能证明银行的入账日期。',
      status: 'pending_review',
    },
    {
      type: 'dispute_playback',
      id: disputeId,
      title: '银行实收金额争议',
      challengerRole: '采购方',
      claim: bankClaim,
      fieldTarget: { targetStepRef: pay, fieldName: 'paid_minor' },
      evidenceChain: [initialProof],
      verdict: '未见银行入账确认。',
      suggestedGapFix: '从付款回执核查付款凭据编号，仍待银行确认。',
      status: 'gap_reported',
    },
  ];
  return {
    document,
    mode: 'W',
    selection: paySelection,
    target: { kind: 'dispute', id: disputeId, supplement: true },
  };
}

export const commentProgram = `const order = FindFulfillmentStory("直接签约")
${Object.entries(commentUpdates)
  .map(
    ([step, narration]) =>
      `ChangeStep(Step(order, "${step}"), {narration:${JSON.stringify(narration)}})`,
  )
  .join('\n')}`;

export const paymentDisputeProgram = `const step = Step(FindFulfillmentStory("直接签约"),"pay")
Dispute(step,{title:"模拟付款核对",challengerRole:"采购方",claim:"采购方声称已支付 45 元",field:"paid_minor",evidence:[{step:step,evidenceLabel:"货款支付回执",field:"paid_minor",explanation:"回执中的模拟付款金额为 45 元。"}],verdict:"模拟回执支持演练中的付款金额，不证明银行真实到账。"})`;

export const supplementProgram = `const step = Step(FindFulfillmentStory("直接签约"),"pay")
Dispute(step,{title:"银行实收金额争议",challengerRole:"采购方",claim:${JSON.stringify(bankClaim)},field:"paid_minor",evidence:[{step:step,evidenceLabel:"货款支付回执",field:"id",explanation:"找到对应的演练回执。"},{step:step,evidenceLabel:"货款支付回执",field:"payment_proof_id",explanation:"该编号来自演练回执，只供对照。"}],verdict:"找到演练中的付款凭据编号，仍未见银行入账确认。",suggestedGapFix:"仍须核对银行入账确认。"})`;

export const alternateProgram = `const baseline = FindFulfillmentStory("直接签约")
const context = FindContext("商品询价磋商")
const buyer = FindRole(context, "询价方")
const supplier = FindRole(context, "报价方")
const inquiry = FindEvidence(context, "商品询价书")
const quote = FindEvidence(context, "商品报价单")
const example = FulfillmentStory("${alternateOrder}",{context:context,provenance:"simulation"})
const asks = Perform(example,inquiry,{id:"ask",actor:buyer,target:supplier,activity:"询价",asOf:"2026-07-08T09:00:00Z",values:{id:"cotton-second-inquiry",sku:"cotton-01",quantity:4}})
Perform(example,quote,{id:"offer",actor:supplier,target:buyer,activity:"报价",asOf:"2026-07-08T10:00:00Z",basedOn:[asks],values:{id:"cotton-second-offer",unitPriceMinor:1600}})
Variation(baseline,example,{kind:"pre_contract"})`;

export const cooperationProgram = `const domain = Context("设备验收",{kind:"domain"})
const client = Party("设备客户",{domain:domain})
const supplier = Party("设备商",{domain:domain})
const lab = Party("独立实验室",{domain:domain})
const product = Product("检测设备",{domain:domain})
const sales = Context("设备交付协议",{kind:"contract"})
const inspection = Context("独立检测协议",{kind:"contract"})
const buyer = Role(sales,"采购方",{kind:"party"})
const seller = Role(sales,"交付方",{kind:"party"})
const principal = Role(inspection,"检测委托方",{kind:"party"})
const inspector = Role(inspection,"检测方",{kind:"party"})
Assign(client,buyer)
Assign(supplier,seller)
Assign(client,principal)
Assign(lab,inspector)
const delivery = Contract(sales,"设备交付合同",{buyer:buyer,seller:seller,subject:product})
const testing = Contract(inspection,"独立检测合同",{buyer:principal,seller:inspector,subject:product})
const askTest = Request(testing,"检测委托",{issuer:principal,debtor:inspector})
Deadline(askTest,{after:askTest.startedAt,within:Hours(24)})
const report = Confirmation(askTest,"实验室检测回执",{issuer:inspector,result:Text()})
const askDelivery = Request(delivery,"设备交付申请",{issuer:buyer,debtor:seller})
Deadline(askDelivery,{after:askDelivery.startedAt,within:Hours(24)})
const confirmDelivery = Confirmation(askDelivery,"设备交付回执",{issuer:seller})
Reference(confirmDelivery,report)
const testingStory = FulfillmentStory("设备送检",{context:inspection,provenance:"simulation"})
const testSigned = Perform(testingStory,testing,{id:"test-contract",actor:principal,target:inspector,activity:"签署",asOf:"2026-08-01T08:00:00Z"})
const testRequested = Perform(testingStory,askTest,{id:"test-request",actor:principal,target:inspector,activity:"委托检测",asOf:"2026-08-01T09:00:00Z",basedOn:[testSigned]})
const tested = Perform(testingStory,report,{id:"report",actor:inspector,target:principal,activity:"签发检测回执",asOf:"2026-08-01T10:00:00Z",basedOn:[testRequested],values:{result:"合格"}})
const deliveryStory = FulfillmentStory("设备交付",{context:sales,provenance:"simulation"})
const testingInstance = Use(deliveryStory,testingStory,{as:"inspection",through:tested})
const saleSigned = Perform(deliveryStory,delivery,{id:"sales-contract",actor:buyer,target:seller,activity:"签署",asOf:"2026-08-01T11:00:00Z"})
const requested = Perform(deliveryStory,askDelivery,{id:"delivery-request",actor:buyer,target:seller,activity:"请求交付",asOf:"2026-08-01T12:00:00Z",basedOn:[saleSigned]})
Perform(deliveryStory,confirmDelivery,{id:"delivery-receipt",actor:seller,target:buyer,activity:"确认交付",asOf:"2026-08-01T13:00:00Z",basedOn:[requested,Step(testingInstance,"report")]})
AssembleBusinessStory("${cooperation}",deliveryStory)`;

export const providerProgram = `const domain = FindContext("支付服务商")
const subscriber = FindParty("用户")
const processor = Party("云桥支付",{domain:domain})
const column = FindProduct("专栏")
const context = Context("云桥代付协议",{kind:"contract"})
const principal = Role(context,"云桥付款委托方",{kind:"party"})
const agent = Role(context,"云桥代付服务方",{kind:"party"})
Assign(subscriber,principal)
Assign(processor,agent)
const mandate = Contract(context,"云桥代付委托",{buyer:principal,seller:agent,subject:column})
const instruction = Request(mandate,"云桥代付指令",{issuer:principal,debtor:agent,billId:Id(),amountMinor:Integer()})
Deadline(instruction,{after:instruction.startedAt,within:Hours(24)})
const receipt = Confirmation(instruction,"云桥代付回执",{issuer:agent,id:Id(),billId:Id(),paidMinor:Integer()})
const receiving = FindContext("内容订阅协议")
InvertDependency(FindEvidence(receiving,"订阅款到账确认"),receipt,{mode:"reuse",role:FindRole(receiving,"订阅到账依据")})
const example = FulfillmentStory("云桥支付划付",{context:context,provenance:"simulation"})
const sign = Perform(example,mandate,{id:"sign",actor:principal,target:agent,activity:"签署",asOf:"2026-08-10T09:10:00Z"})
const instructed = Perform(example,instruction,{id:"instruct",actor:principal,target:agent,activity:"发代付指令",asOf:"2026-08-10T09:15:00Z",basedOn:[sign],values:{billId:"author-onboarding-and-royalty-bill-1",amountMinor:3900}})
const transferred = Perform(example,receipt,{id:"transfer",actor:agent,target:principal,activity:"签发代付回执",asOf:"2026-08-10T10:00:00Z",basedOn:[instructed],values:{id:"cloudbridge-transfer-sample",billId:"author-onboarding-and-royalty-bill-1",paidMinor:3900}})
const baseline = FindFulfillmentStory("订阅、确认到账与开通")
const journey = AssembleBusinessStory("${providerJourney}",baseline)
Use(journey,example,{slot:Step(baseline,"payment-proof-slot"),through:transferred})
Variation(baseline,example,{kind:"roleify_and_invert_dependency",assembly:journey})`;
