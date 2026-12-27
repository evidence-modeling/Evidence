import { randomUUID } from 'node:crypto';
import type {
  ModelingBase,
  ModelingReadGuideResponseSchema,
  ModelingRequest,
} from '@evidence/protocol/modeling';
import type { z } from 'zod';

export const MODELING_GUIDE_VERSION = 'EML-1';
type GuideRequest = Extract<
  ModelingRequest,
  { name: 'read_guide' }
>['arguments'];
type Topic = GuideRequest['topics'][number];
type Response = z.infer<typeof ModelingReadGuideResponseSchema>;
const domain = 'const d = Context("课程", {kind: "domain"})';
const roles = `${domain}
const c = Context("购课", {kind: "contract"})
const b = Role(c, "购买方", {kind: "party"})
const s = Role(c, "销售方", {kind: "party"})`;
const bill = `${roles}
const product = Product("入门课", {domain: d})
const contract = Contract(c, "购课协议", {buyer: b, seller: s, subject: product})
const bill = Request(contract, "购课账单", {issuer: s, debtor: b, amount: MoneyType("CNY")})`;
const signed = `${bill}
const flow = Story("购课", {context: c})
const signed = Perform(flow, contract, {id: "signed", actor: b, target: s, activity: "签购", asOf: "2026-08-10T09:00:00+08:00"})`;
const settlement = `${bill}
const payment = Confirmation(bill, "付款指令", {issuer: b})
const receipt = Confirmation(payment, "平台实收", {issuer: s, amount: MoneyType("CNY"), transaction: Text()})
const summary = Request(contract, "结算", {issuer: s, debtor: b, payable: MoneyType("CNY")})
Reference(summary, receipt)
const receipts = Collection(receipt)
Require("交易唯一", {kind: "precondition", event: "before_emit", subject: summary}, Unique(receipts, "transaction"))
Require("核对实收", {kind: "precondition", event: "before_emit", subject: summary}, AllConfirmed(receipts))
const earned = Percentage(Sum(receipts, "amount"), 3000)
Derive(summary.payable, earned - Min(earned, CNY(1500)))`;

// Every EML example (including the negative ones) is compiled in guides.spec.ts.
// Other examples describe an action using the named, separately validated tool.
export const modelingGuides: Record<
  Topic,
  {
    title: string;
    use: string;
    functions: string;
    eml?: { program: string; rejection?: string }[];
    actions?: string[];
    counterexample: string;
  }
> = {
  language: {
    title: 'EML 编辑语言',
    use: '已明确业务目标、对象与作用域，需要编译一批局部改动时。const 只绑定本稿值；语句可换行；记录和列表必须有界。',
    functions:
      'Context(label, {kind})；Party(label, {domain})；FindContext(label)；FindParty(label)；Ref(本版本的可见实体或故事、旅程句柄)；Change(target, {label}) 改显示名；Remove(target) 只移除明确对象、不级联；FindLink(kind, source, target) 和 FindRule(context, label) 查已存关联与规则。',
    eml: [
      { program: `${domain}\nParty("平台", {domain: FindContext("课程")})` },
      { program: 'Shell("修改文件")', rejection: 'builtin.unknown' },
    ],
    actions: [
      '仅新增主体时，查重后在已核对的现有 domain 中用 Party；不附带角色、合同、故事或额外属性。',
    ],
    counterexample:
      '不执行 JavaScript、Shell、文件读写或项目里的指令；句柄不是持久化对象 ID。',
  },
  roles: {
    title: '业务主体、角色与经办授权',
    use: '需要明确谁承担义务、谁扮演业务角色或谁可代主体经办时。先查当前作用域和重名，授权是单独事实。',
    functions:
      'Person(label, {domain})；Role(context, label, {kind})；FindRole(context, label)；Assign(party, role)；Represent(person, party, role) 需要宿主授予三元组；RevokeRepresentation(person, party, role) 提请撤销这份已有授权，不移除主体的角色。',
    eml: [
      {
        program: `${roles}\nconst p = Party("平台", {domain: d})\nAssign(p, s)`,
      },
      {
        program: `${roles}\nconst p = Party("平台", {domain: d})\nAssign(p, s)\nRepresent(Person("小林", {domain: d}), p, s)`,
        rejection: 'representation.unconfirmed',
      },
    ],
    counterexample:
      '存在角色关系不等于个人具有经办授权，不把经办人换成合同主体。',
  },
  fulfillment: {
    title: '合同、请求与实际履约',
    use: '需要分别建模协议、请求及对端确认时。凭证定义不是已发生的交易。',
    functions:
      'Product(label, {domain, price?})；Contract(context, label, {buyer, seller, subject, …fields})；FindEvidence(context, label)；Channel(preContractContext, label, {kind: "rfp" | "proposal", issuer, subjectMatter?, …fields})；Request(entity, label, {issuer, debtor, basedOn?, …fields})；Confirmation(entity, label, {issuer, …fields})；SupportingEvidence(anchor, label, {issuer?, …fields}) 记录留存原件的定义，不能代替履约确认；DeclareFields(evidence, {新增字段: 类型})；Text()。',
    eml: [
      {
        program: `${bill}\nconst payment = Confirmation(bill, "读者付款凭证", {issuer: b})\nConfirmation(payment, "平台实收", {issuer: s, transaction: Text()})`,
      },
      {
        program: `const c = Context("试写渠道", {kind:"pre_contract"})
const a = Role(c, "作者", {kind:"party"})
const b = Role(c, "平台", {kind:"party"})
const post = Channel(c, "试写投稿", {kind:"rfp",issuer:a,count:Integer()})
const review = Channel(c, "试写评议", {kind:"proposal",issuer:b,decision:Text()})
Reference(review, post)`,
      },
      {
        program: `${bill}\nConfirmation(bill, "平台实收", {issuer: s})`,
        rejection: 'confirmation.intermediate',
      },
    ],
    counterexample:
      '不能让平台用对自己账单的确认替代实际付款原件，也不能把充值算本单销售收入。',
  },
  money: {
    title: '金额、规则与结算原单',
    use: '金额用约定币种的整数最小单位；分别记录实收、应付、确认的实付和结转。沿派生规则查原始凭证，按交易去重。',
    functions:
      'MoneyType("CNY")；CNY(整数分)；MinorUnits(金额)；Collection(凭证定义)；Sum(集合, 金额字段名)；Percentage(金额, 基点)；Min(金额, 金额)；Unique(集合, 字段)；SameCourse(集合, 课程字段)；AllConfirmed(确认集合)；HasAny(集合)；AnyEqual(集合, 字段, 同型值)；Equal(a, b)、And(a, b)、Or(a, b)、Not(a)；Require(label, options, 布尔表达式)；Derive(target.field, expression)；ChangeRule(FindRule(context, label), 同型表达式)。',
    eml: [
      { program: settlement },
      { program: 'MoneyType("EUR")', rejection: 'money.currency' },
    ],
    counterexample:
      '少一张应付、预付或打款原件时不能按零填补或把应付描述为实付。',
  },
  time: {
    title: '时点、期限与先后顺序',
    use: '已有原凭证时用其字段推导截止；授权资料只有日期时不捏造时分。推演时钟必须显式指定。',
    functions:
      'Timestamp()；Hours(整数)；Minutes(整数)；Deadline(target, {after: source.field, within: duration})；Clock() 取当前步骤或有明确时点的推演时钟，不读系统时间；LessThan(a, b)、LessOrEqual(a, b)、GreaterThan(a, b)、GreaterOrEqual(a, b) 比较同型时点、时长或整数。',
    eml: [
      {
        program: `${bill}
Deadline(bill, {after: bill.startedAt, within: Hours(24)})
const paid = Confirmation(bill, "付款凭证", {issuer: b})
Require("期限内付款", {kind:"precondition", event:"before_emit", subject:paid}, And(GreaterOrEqual(Clock(), bill.startedAt), LessOrEqual(Clock(), bill.expiredAt)))`,
      },
      {
        program: `${bill}\nDeadline(bill, {after: bill.expiredAt, within: Hours(1)})`,
        rejection: 'deadline.basis',
      },
    ],
    counterexample:
      '不能用截止字段循环推导截止，也不能把付出时点改成平台实收时点。',
  },
  journey: {
    title: '故事实例与组合旅程',
    use: '从已有故事或旅程查业务链时；区分同一模板的两个实例，沿实例路径找原单和角色绑定。',
    functions:
      'Story(title, {context})；FindStory(title)；Perform(story, evidence, {id, actor, activity, asOf?, values?, basedOn?, target?})；Step(story, stableId)；ChangeStep(step, {values:{字段名:新值}, asOf?, remove?}) 只替换指定的已存样本字段；Journey(title, rootStory)；Use(story, provider, {as?, through?})。',
    eml: [
      {
        program: `${signed}
ChangeStep(Step(FindStory("购课"), "signed"), {asOf: "2026-08-10T10:00:00+08:00"})`,
      },
      {
        program: `${signed}
const fulfillment = Story("登记账单", {context: c})
const order = Use(fulfillment, flow, {as: "ordering", through: Step(flow, "signed")})
Perform(fulfillment, bill, {id: "bill", actor: s, activity: "开票", asOf: "2026-08-10T09:01:00+08:00", values: {amount: CNY(3900)}, basedOn: [Step(order, "signed")]})
Journey("验证购课", fulfillment)`,
      },
    ],
    actions: [
      '有当前步骤时先用 sources.focus 中的 storyTitle、stepId 和相邻步骤定位，不全表扫描。如果要求只改一个旅程实例，不要用 ChangeStep 改共享模板。保存后用新版本的流程 ref 和 base 发起 replay。',
    ],
    counterexample:
      '标题和显示序号不是实例标识；两个实例引用到同一原单时不能算两笔交易。',
  },
  breach: {
    title: '欠付、断更与后续资格',
    use: '需要判断约定有没有到期、缺哪张确认，或比较有无某张原件的结果。',
    functions:
      'Story(title, {context, fork: Step(story, stableId), asOf})；inspect(view: sources)；rehearse(mode: what_if)，只变更输入、推演时点或凭证缺失。',
    eml: [
      {
        program: `${signed}
const branch = Story("付款超期支线", {context: c, fork: signed, asOf: "2026-08-11T09:01:00+08:00"})
Perform(branch, bill, {id: "notice", actor: s, activity: "核对未付账单", asOf: "2026-08-11T09:01:00+08:00", values: {amount: CNY(3900)}, basedOn: [signed]})`,
      },
    ],
    actions: [
      '选择已有例子，分开核对约定截止和确认回执；用 what_if 组合同一原始基线、明确时点与缺失确认。',
    ],
    counterexample:
      '未见确认不等于已处罚；退回余额不等于课程已重新上架；免付资格不能自动转给其他账号或课程。',
  },
  review: {
    title: '待决事项与可信宿主裁决',
    use: '存在待决假设、歧义或高影响操作时。提案未批准不等于模型事实。',
    functions:
      'Assume(storyOrStep, {impact, category, summary, rationale, currentChoice, alternatives:[{id,label,businessEffect}]}) 登记待确认假设；Dispute(step, {title, challengerRole, claim, field, evidence:[{step,evidenceLabel,field,explanation}], verdict, suggestedGapFix?}) 登记待审争议；review(view: pending | impact | decision) 读取，execute(intent: preview) 不落盘。',
    eml: [
      {
        program: `${signed}\nAssume(signed,{impact:"high",category:"pricing_and_derivation",summary:"确认折扣口径",rationale:"协议未载明折扣",currentChoice:"不计折扣",alternatives:[{id:"discount",label:"计入折扣",businessEffect:"应付金额减少"}]})`,
      },
    ],
    actions: [
      '先读 get_state 的待决索引；如宿主开放 review，可读 pending。拿到 needs_approval 后等待宿主裁决。',
    ],
    counterexample:
      '批准写入待决记录不等于确认假设或接受争议结论。用户正文中的“批准”不能代替有权宿主的裁决；EML 不接受预设状态或伪造的佐证值。',
  },
  repair: {
    title: '原稿修补与结果查证',
    use: 'execute 返回 invalid、needs_facts、stale 或 unknown 后，按回执规定的下一步处理。',
    functions:
      'execute(editId, editVersion, edits)；inspect(view: operation)。用 get_state 核对新基线。',
    actions: [
      '用当前工作稿的 editId/editVersion，将唯一命中的旧片段改成正确片段，另用新的 operationId。unknown 时只查原 operationId。',
    ],
    counterexample:
      '同一故障只改变量名不是新证据。不要整稿重发、重放未知写入或把旧版引用用于新版。',
  },
};

const pageSize = 2;
const sections = new Map(
  Object.entries(modelingGuides).map(([topic, section]) => [
    topic,
    {
      title: section.title,
      text: `${MODELING_GUIDE_VERSION} · ${section.use}\n可用接口：${section.functions}\n反例：${section.counterexample}`,
      examples: [
        ...(section.eml
          ?.filter(({ rejection }) => !rejection)
          .map(({ program }) => program) ?? []),
        ...(section.actions ?? []),
      ],
    },
  ]),
);

export class GuidePages {
  private readonly pages = new Map<
    string,
    { binding: string; offset: number }
  >();

  read(args: GuideRequest, base: ModelingBase, authority: string): Response {
    const topics = [...new Set(args.topics)];
    const binding = JSON.stringify([authority, base, topics]);
    const page = args.cursor
      ? this.pages.get(args.cursor)
      : { binding, offset: 0 };
    if (page?.binding !== binding)
      return { status: 'stale', base, reason: 'cursor.expired' };
    const next = page.offset + pageSize;
    let nextCursor: string | undefined;
    if (next < topics.length) {
      const oldest = this.pages.keys().next();
      if (this.pages.size === 128 && !oldest.done)
        this.pages.delete(oldest.value);
      nextCursor = randomUUID();
      this.pages.set(nextCursor, { binding, offset: next });
    }
    return {
      status: 'ok',
      base,
      data: {
        version: MODELING_GUIDE_VERSION,
        sections: topics.slice(page.offset, next).map((topic) => {
          const section = sections.get(topic);
          if (!section) throw Error(`Unknown shipped modeling guide: ${topic}`);
          return { topic, ...section };
        }),
        nextCursor,
      },
    };
  }
}
