import type { ModelingRequest } from '@evidence/protocol/modeling';

export type GuideRequest = Extract<
  ModelingRequest,
  { name: 'read_guide' }
>['arguments'];

// The published index is also the path contract for every page and cross-link.
export const guideIndex = [
  { path: 'methods/first-draft', when: '把业务材料落成可审核的首稿' },
  { path: 'methods/four-color', when: '从关键事实逐项追到原件、规则及负责方' },
  { path: 'methods/fulfillment', when: '从请求、履行到完成依据' },
  { path: 'methods/storytelling', when: '把业务事实按时间讲给经办人' },
  { path: 'methods/local-edit', when: '只改一个已知对象或追溯一张原件' },
  { path: 'methods/evolution', when: '扩充已有领域、合同或履约链' },
  { path: 'methods/alternative', when: '比较另一种做法或保存独立第二例' },
  { path: 'methods/review', when: '处理指定实例的批注、假设或争议' },
  { path: 'methods/rehearsal', when: '正式回放或只读推演' },
  { path: 'concepts/context', when: '划分业务域和约定的边界' },
  { path: 'concepts/roles', when: '辨别主体、职责、权益与能力' },
  { path: 'concepts/evidence', when: '区分凭证定义与实际原件' },
  { path: 'concepts/obligations', when: '判断是否形成义务' },
  { path: 'concepts/rules', when: '判断值来自计算还是录入' },
  { path: 'concepts/simulation', when: '区分演练样本与历史' },
  { path: 'patterns/pricing', when: '区分参考价、主动报价、询报价和成交价' },
  { path: 'patterns/negotiation', when: '有征询时核对本轮询价、响应与采纳' },
  { path: 'patterns/direct-contract', when: '没有独立协商时确认当次成交条件' },
  { path: 'patterns/delivery', when: '按明细、批次或阶段核对交付范围' },
  { path: 'patterns/settlement', when: '按期间、用量或收入分成核对结算依据' },
  { path: 'patterns/refund', when: '核对退款条件、原收款与实际退回结果' },
  { path: 'patterns/cross-contract', when: '跨约定复用同一原件而不转移责任' },
  { path: 'patterns/performance', when: '内部目标、工作成果与考核归属' },
  { path: 'patterns/third-party', when: '外部系统提供结果或承担责任' },
  { path: 'patterns/procurement', when: '采购交接与验收' },
  { path: 'patterns/sales', when: '销售应付、付款和实收' },
  { path: 'patterns/service', when: '服务征询、签约与履约' },
  { path: 'patterns/subscription', when: '试读、订阅与开通权益' },
  { path: 'patterns/repair-return', when: '送修返还、拒收及签收争议' },
  { path: 'eml/language', when: '查语句、引用与内置签名' },
  { path: 'eml/scenes', when: '分幕、绑定输入与资源操作' },
  { path: 'eml/roles', when: '声明角色、能力和经办授权' },
  { path: 'eml/fulfillment', when: '声明渠道、合同和履约凭证' },
  { path: 'eml/money', when: '金额、币种与结算算子' },
  { path: 'eml/time', when: '时钟与截止时点' },
  { path: 'eml/assembly', when: '编排步骤与前置实例' },
  { path: 'eml/rules', when: '编写守卫、派生或反例' },
  { path: 'eml/breach', when: '推演违约支线' },
  { path: 'eml/review', when: '登记假设、争议与第二例' },
  { path: 'eml/edit', when: '修改已有对象或单步' },
  { path: 'diagnostics/syntax', when: '语句或参数解析失败' },
  { path: 'diagnostics/references', when: '名称、字段或句柄无法定位' },
  { path: 'diagnostics/semantics', when: '类型、角色或规则不成立' },
  { path: 'diagnostics/evidence', when: '签发方、确认或渠道有误' },
  { path: 'diagnostics/repair', when: '修稿、补事实或核对提交' },
] as const;

export type GuidePath = 'index' | (typeof guideIndex)[number]['path'];

export interface GuideExample {
  program: string;
  rejection?: { status: 'invalid' | 'needs_facts'; code: string };
}

export interface GuideDocument {
  title: string;
  kind: 'index' | 'guide' | 'example' | 'diagnostic';
  text: string;
  related: readonly { path: GuidePath; when: string }[];
  eml?: readonly GuideExample[];
}

export type GuideDocuments<Category extends string> = Record<
  Extract<GuidePath, `${Category}/${string}`>,
  GuideDocument
>;
