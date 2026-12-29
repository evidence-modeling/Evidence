import type { GuideDocuments } from './guide-content.js';

export const conceptGuides = {
  'concepts/context': {
    title: '业务域与情境边界',
    kind: 'guide',
    text: '业务故事按时间串起经历，人的想法可以只记原话。业务域组织主体、标的和资源操作；合同情境组织这次约定的当事角色和履约凭证；签约前情境只记录实际征询与方案，不承载已生效义务。先确认对象归属再复用，同名不等于同一对象。企业内部职责协议或纯领域流程不必硬套成双边交易。',
    related: [
      { path: 'concepts/roles', when: '分辨主体、职责或经办授权' },
      { path: 'concepts/obligations', when: '判定流程或约定是否形成义务' },
      { path: 'methods/evolution', when: '在已有模型上增加业务范围' },
      { path: 'eml/language', when: '创建或定位上下文' },
    ],
  },
  'concepts/roles': {
    title: '主体、当事方角色、权益与能力',
    kind: 'guide',
    text: `谁在办事？Party 是业务主体，Person 表示自然人。核实是同一主体就复用，按各情境的职责分配当事方角色。读者自己订阅时可直接担当买方；只有代购、赠阅等事实才需要区分购买人和受益人。不要因页面、API 或操作不同就重复建角色。经办人代表主体还需宿主确认授权。
管的是什么？Product 是标的。会员状态记在领域资源上；可独立开通、续期、撤销或核销的权益用 Resource 表达，记录归属、有效期或余额。角色不能说明某人的权益是否仍有效，合同身份也不自动授予领域写权限。
谁提供计算？领域角色代表可替换的计算能力，例如有效期计算器。它能提供凭证字段值，不能代替操作人创建权益，也不能替责任方确认履约。微信等只传话、传图时是方式，不另建外部能力或义务。`,
    related: [
      { path: 'eml/roles', when: '声明或复用角色、能力、关系' },
      { path: 'eml/scenes', when: '区分权益的写入、查阅与履约确认' },
      { path: 'patterns/subscription', when: '看同一读者如何订阅并取得权益' },
      { path: 'concepts/evidence', when: '分辨责任方和凭证签发方' },
    ],
  },
  'concepts/evidence': {
    title: '凭证定义、实际原件与签发人',
    kind: 'guide',
    text: '定义一张凭证，只说明以后要记录什么，不证明已经有这张原件。合同记约定，请求记谁要求谁办什么，履约确认记责任方完成了什么，留存原件只提供额外依据。交付与验收、付款与实收分开查证；同一原件被多处引用仍是一笔业务。',
    related: [
      { path: 'eml/fulfillment', when: '为请求、确认或留存原件选签名' },
      { path: 'methods/local-edit', when: '定向追溯或修订原件字段' },
      { path: 'diagnostics/evidence', when: '签发角色、收讫凭证或渠道不成立' },
    ],
  },
  'concepts/obligations': {
    title: '约定、义务与完成条件',
    kind: 'guide',
    text: '先说清谁对谁承诺什么、何时被请求履行、凭什么算完成。签约前的报价或方案不是承诺已生效，发送申请也不是支付；验收若是独立责任，不能被交付代替。不了解豁免、违约或后续资格时，分别说明约定和可查原件，不从缺页推断处罚。',
    related: [
      { path: 'concepts/evidence', when: '确定哪张凭证能证明完成' },
      { path: 'concepts/rules', when: '约定需要可执行的检查或派生结果' },
      { path: 'eml/breach', when: '比较欠付、逾期或缺失确认的后果' },
    ],
  },
  'concepts/rules': {
    title: '规则、业务值与约定口径',
    kind: 'guide',
    text: '放行条件用守卫，计算结果用派生，原件录入值仍保留其来源。普通计价不需要另设计算领域。同一正向案例仅改变一项可提交输入，若同一守卫按真实约定拒收，就可留作业务反例；权限或语法错误不是业务反例。已有已确认口径不被样例、空缺或不同材料覆盖。',
    related: [
      { path: 'eml/rules', when: '编写守卫、派生或反例' },
      { path: 'eml/money', when: '分辨金额、币种、集合与结算' },
      { path: 'eml/time', when: '从原件推导截止时点' },
    ],
  },
  'concepts/simulation': {
    title: '演练不是业务历史',
    kind: 'guide',
    text: '演练用明确的模拟来源、相容的样本与有时区的时钟验证流程。样本、时间和派生值不证明实际交易、到账、验收或逾期，未标注也不自动证明真实。补记历史必须定位原件、原故事与实际时点；缺失就问。比较假设不改已保存模型。',
    related: [
      { path: 'eml/assembly', when: '在故事或步骤上标注模拟' },
      { path: 'methods/rehearsal', when: '回放已保存流程或只读反事实比较' },
      {
        path: 'patterns/repair-return',
        when: '查看带正反演练和待决口径的首稿',
      },
    ],
  },
} satisfies GuideDocuments<'concepts'>;
