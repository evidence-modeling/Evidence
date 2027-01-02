const clock = '2026-02-01T09:00:00Z';
const deadline = '2026-05-01T09:00:00Z';
const q = JSON.stringify;

function contract(
  name: string,
  subject: string,
  buyer: string,
  seller: string,
) {
  return `const domain = Context(${q(`${name}业务`)}, {kind:"domain"})
const context = Context(${q(`${name}合同`)}, {kind:"contract"})
const buyer = Role(context, ${q(buyer)}, {kind:"party"})
const seller = Role(context, ${q(seller)}, {kind:"party"})
Assign(Party(${q(`演练${buyer}`)}, {domain:domain}), buyer)
Assign(Party(${q(`演练${seller}`)}, {domain:domain}), seller)
const contract = Contract(context, ${q(name)}, {buyer:buyer,seller:seller,subject:Product(${q(subject)}, {domain:domain})})`;
}

function step(
  story: string,
  variable: string,
  evidence: string,
  actor: 'buyer' | 'seller',
  narration: string,
  basedOn: string[] = [],
  values = '{}',
  asOf = clock,
) {
  return `const ${variable} = Create(${story}, ${evidence}, {id:${q(variable.toLowerCase())},actor:${actor},target:${actor === 'buyer' ? 'seller' : 'buyer'},activity:${q(narration)},narration:${q(narration)},asOf:${q(asOf)},basedOn:[${basedOn.join(',')}],values:${values}})`;
}

function repair(composition: boolean) {
  return `${contract('维修服务单', '待维修设备', '客户', '维修点')}
const inspection = Request(contract,"检修申请",{responsible:buyer,debtor:seller,serial:Text(),workOrder:Text()})
const report = Confirmation(inspection,"检修报告",{responsible:seller,result:Text()})
const returned = Request(contract,"返还申请",{responsible:seller,debtor:buyer,basedOn:report,id:Id(),serial:Text(),workOrder:Text()})
const receipt = Confirmation(returned,"签收回执",{responsible:buyer,serial:Text(),workOrder:Text()})
const flow = Story("检修设备",{context:context,provenance:"simulation"})
${step('flow', 'sign', 'contract', 'buyer', '客户和维修点签订维修服务单')}
${step('flow', 'request', 'inspection', 'buyer', '客户送交设备并提出检修', ['sign'], `{serial:"DEMO001",workOrder:"WO001",expiredAt:${q(deadline)}}`)}
${step('flow', 'tested', 'report', 'seller', '维修点维修、复测后交给客户检修报告', ['request'], '{result:"复测正常"}')}
${
  composition
    ? `const returnFlow = Story("返还设备",{context:context,provenance:"simulation"})
const repaired = Use(returnFlow,flow,{as:"repair",through:tested})`
    : ''
}
${step(composition ? 'returnFlow' : 'flow', 'handoff', 'returned', 'seller', '维修点对照原工单发起返还', [composition ? 'Step(repaired,"tested")' : 'tested', composition ? 'Step(repaired,"sign")' : 'sign'], `{serial:"DEMO001",workOrder:"WO001",expiredAt:${q(deadline)}}`)}
${step(composition ? 'returnFlow' : 'flow', 'received', 'receipt', 'buyer', '客户核对实收设备编号后签收', ['handoff'], '{serial:"DEMO001",workOrder:"WO001"}')}
const incorrect = Counterexample(received,{id:"wrong-serial",title:"设备编号不符",inputs:{serial:"DEMO002"},basedOn:[handoff]})
Require("只签收工单对应的设备",{kind:"precondition",event:"before_write",subject:receipt,counterexamples:[incorrect]},Equal(receipt.serial,returned.serial))
Assume(received,{impact:"high",category:"deadline_and_breach",summary:"返还选自取还是快递寄回",rationale:"寄送费用归属待确认",currentChoice:"本次仅演练到店自取",alternatives:[{id:"ship",label:"快递寄回",businessEffect:"需确认运费责任并核实客户签收"}]})
${composition ? 'Story("检修、返还及签收",{rootStory:returnFlow})' : ''}`;
}

export const restorationPrograms = {
  R01: repair(false),
  A01: `${contract('设备检测协议', '待检测设备', '客户', '检测方')}
const submitted = Request(contract,"送检申请",{responsible:buyer,debtor:seller,sampleCount:Integer()})
const report = Confirmation(submitted,"检测报告",{responsible:seller,qualifiedCount:Integer()})
const bill = Request(contract,"结算单",{responsible:seller,debtor:buyer,basedOn:report,quantity:Integer()})
const paid = Confirmation(bill,"付款回执",{responsible:buyer})
const flow = Story("送检、出报告与结算",{context:context,provenance:"simulation"})
${step('flow', 'sign', 'contract', 'buyer', '双方签订检测协议')}
${step('flow', 'sample', 'submitted', 'buyer', '客户送交本批待检样本', ['sign'], `{sampleCount:5,expiredAt:${q(deadline)}}`)}
${step('flow', 'tested', 'report', 'seller', '检测方出具检测报告', ['sample'], '{qualifiedCount:4}')}
${step('flow', 'invoice', 'bill', 'seller', '检测方按暂用口径开出结算单', ['sign', 'tested'], `{quantity:5,expiredAt:${q(deadline)}}`)}
${step('flow', 'payment', 'paid', 'buyer', '客户按协议结算本次检测费', ['invoice'])}
Assume(invoice,{impact:"high",category:"pricing_and_derivation",summary:"检测费计费数量口径",rationale:"协议未指明基数且客户可能补送",currentChoice:"本例暂按送检数计费",alternatives:[{id:"qualified",label:"按报告中的合格数",businessEffect:"不合格样本不计费，应付金额减少"}]})`,
  S06: `${contract('商业产品与服务协议', '工时材料服务', '客户', '承包方')}
const delivery = Request(contract,"交付要求",{responsible:buyer,debtor:seller,scope:Text()})
const delivered = Confirmation(delivery,"实际交付记录",{responsible:seller})
const assessment = Request(contract,"验收申请",{responsible:seller,debtor:buyer,basedOn:delivered})
const accepted = Confirmation(assessment,"客户验收确认",{responsible:buyer})
const bill = Request(contract,"工时材料发票",{responsible:seller,debtor:buyer,basedOn:accepted,amount:MoneyType("CNY")})
const paid = Confirmation(bill,"付款回执",{responsible:buyer})
const flow = Story("模拟工时材料交付至付款",{context:context,provenance:"simulation"})
${step('flow', 'sign', 'contract', 'buyer', '客户与承包方签署商业协议')}
${step('flow', 'requested', 'delivery', 'buyer', '客户要求按协议交付服务', ['sign'], `{scope:"演练服务",expiredAt:${q(deadline)}}`)}
${step('flow', 'tendered', 'delivered', 'seller', '承包方交付本笔工时材料服务', ['requested'])}
${step('flow', 'check', 'assessment', 'seller', '承包方提请客户核对本笔交付', ['sign', 'tendered'], `{expiredAt:${q(deadline)}}`)}
${step('flow', 'acceptance', 'accepted', 'buyer', '本演练按交付后六十天推定验收', ['check'], '{}', '2026-04-02T09:00:00Z')}
${step('flow', 'invoice', 'bill', 'seller', '承包方提交本笔工时材料发票及佐证', ['sign', 'acceptance'], `{amount:CNY(10000),expiredAt:${q(deadline)}}`, '2026-04-02T10:00:00Z')}
${step('flow', 'payment', 'paid', 'buyer', '客户按约定费率和上限审核后付款', ['invoice'], '{}', '2026-04-02T11:00:00Z')}
Assume(sign,{impact:"high",category:"variation_point",summary:"确认合同条款版本",rationale:"签订版本尚未核实",currentChoice:"演练采用工时材料合同的替代条款",alternatives:[{id:"basic",label:"使用基本版条款",businessEffect:"客户验收和收到合规发票后付款，且不套用替代版推定期限"}]})
Assume(acceptance,{impact:"high",category:"deadline_and_breach",summary:"是否书面另约验收期限",rationale:"未见原合同补充约定",currentChoice:"无另约且未更早验收，交付后60天推定验收",alternatives:[{id:"override",label:"按书面另约的验收时点",businessEffect:"推定验收日期和支付门槛可能改变"}]})
Dispute(acceptance,{title:"是否提前达到验收条件",challengerRole:"承包方",claim:"交付后第59天就算验收",field:"asOf",evidence:[{step:sign,evidenceLabel:"商业产品与服务协议",field:"asOf",explanation:"核对同一笔协议"},{step:tendered,evidenceLabel:"实际交付记录",field:"asOf",explanation:"以本笔实际交付为起点"},{step:acceptance,evidenceLabel:"客户验收确认",field:"asOf",explanation:"核对本笔演练推定验收时点"}],verdict:"无另约且未更早验收，交付后60天推定验收，本样本不支持第59天的主张。"})`,
  S07: repair(true),
};
