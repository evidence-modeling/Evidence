import type { GuideDocuments } from './guide-content.js';

export const diagnosticGuides = {
  'diagnostics/syntax': {
    title: '修正字符、语句或内置函数',
    kind: 'diagnostic',
    text: 'syntax.character：从行列找到不支持的字符；例如删除行尾分号，改用换行。syntax.statement：检查是否把两条语句连在一行，或把表达式当成独立语句。若报告字符串或标记错误，核对半角引号与对应括号。builtin.unknown / builtin.arity：核对 EML 的可用函数和参数数目，不提交 JavaScript、Shell 或文件命令。条件选择只用 If(条件, 成立值, 不成立值)，不写 ? : 或其他函数名。只改诊断指向的片段。',
    related: [
      { path: 'eml/language', when: '不确定语句或内置函数写法' },
      { path: 'eml/rules', when: '需要条件选择的签名和示例' },
      { path: 'diagnostics/repair', when: '用宿主返回的编辑版本提交局部替换' },
    ],
    eml: [
      {
        program: 'Context("配送", {kind: "domain"});',
        rejection: { status: 'invalid', code: 'syntax.character' },
      },
      {
        program: 'Context("配送", {kind: "domain"}) FindContext("配送")',
        rejection: { status: 'invalid', code: 'syntax.statement' },
      },
    ],
  },
  'diagnostics/references': {
    title: '定位缺失、歧义或失效的引用',
    kind: 'diagnostic',
    text: '在当前版本及准确归属下查名称、稳定步骤 ID 或实际字段。reference.invalid：Ref 只收当前授权可见的工具句柄；重查当前基线和目标，不传内部 ID、标题或失效句柄。role.notFound 先核对角色所在情境，name.forward 把声明移到引用前，field.unknown 核对凭证字段。遇到同名候选时用原件确认身份，不补猜。',
    related: [
      { path: 'methods/local-edit', when: '已有选区或原件，需要定向查找' },
      { path: 'eml/language', when: '要核对 Ref 和 Find 签名' },
      { path: 'eml/roles', when: '角色在别的情境或需要业务绑定' },
    ],
    eml: [
      {
        program: 'Ref("made-up")',
        rejection: { status: 'invalid', code: 'reference.invalid' },
      },
      {
        program: `const d = Context("配送", {kind: "domain"})
Party("发货方", {domain: d})
Party("发货方", {domain: d})`,
        rejection: { status: 'needs_facts', code: 'identity.ambiguous' },
      },
    ],
  },
  'diagnostics/semantics': {
    title: '核对字段类型、规则或结构约束',
    kind: 'diagnostic',
    text: `语法通过也不代表模型成立。type / rule / deadline / story 诊断先核对对象种类、字段类型、归属、依赖和时点；比如 domain 与 contract 不能互换、截止字段不能作为自己的起算依据、规则目标不能读取自身。
rule.type：If 的条件必须是 bool，两个分支必须同型且类型明确，最后结果须与派生字段或守卫同型。引号内是文本，不会执行；改成直接使用业务字段和 EML 算子，不补造字段或口径。
role.foreign / relationship.endpoint：先找原 Party，再用 Assign 绑定所在情境的当事方角色。领域资源的 roles 只列本域写入者，不能照搬合同卖方。会员状态、可独立管理的权益用 Resource，不用权限角色。
story.deniedActors / story.reference：按诊断位置核对 actor 和拒绝名单。读写资源或查阅凭证都用 party，拒绝名单不含执行者；只有出具履约确认可用该确认声明的 third_party 回调。凭证槽填在工作对象位置，不是调用者。
attribute.capabilitySource.unlinked：核对操作和输出，用 Reference 把凭证连到计算器，再用 CapabilityOutput 取字段。计算有效期不会创建会员资源；实际开通用 Create 或 Update，按约定另由责任方确认。`,
    related: [
      { path: 'eml/language', when: '需要核对上下文类型或参数形状' },
      { path: 'eml/roles', when: '区分当事方、履约回调和能力输出' },
      { path: 'eml/scenes', when: '核对领域资源写入者、权益输入或查阅角色' },
      { path: 'eml/rules', when: '规则类型、依赖或反例不匹配' },
      { path: 'eml/time', when: '截止起算依据或时钟不合法' },
      { path: 'eml/assembly', when: '步骤归属、时点或依据不合法' },
    ],
    eml: [
      {
        program: 'Context("配送", {kind: "warehouse"})',
        rejection: { status: 'invalid', code: 'context.kind' },
      },
      {
        program: `const d = Context("阅读", {kind:"domain"})
const c = Context("订阅", {kind:"contract"})
const calculator = Role(c, "期限计算器", {kind:"domain", capabilities:{estimate:{outputs:{days:Integer()}}}})
Resource("阅读权益", {domain:d, roles:[calculator]})`,
        rejection: { status: 'invalid', code: 'type.entity' },
      },
    ],
  },
  'diagnostics/evidence': {
    title: '责任方、中间确认与渠道标的',
    kind: 'diagnostic',
    text: 'evidence.responsible：查明谁对凭证负责，不能把查阅者当作责任方。confirmation.intermediate：核对谁请求、谁履行、对方凭什么确认；例如卖方实收前要核对买方付款凭证，不用卖方自出账单代替。channel.subject / entity.channelEntry.subject：商品入口引用标的，服务入口才显式写 subjectMatter:"service"。entity.channelRound.unreachable：从当前轮沿响应关系核对到本渠道入口，不补造征询。缺可信原件、权责或授权时，问具体业务事实，不编造中间凭证。',
    related: [
      { path: 'patterns/pricing', when: '确认渠道从征询还是主动报价开始' },
      { path: 'eml/fulfillment', when: '修正责任角色、确认依据或渠道字段' },
      { path: 'patterns/procurement', when: '区分留存纪要、供货和验收' },
      { path: 'patterns/sales', when: '区分付款原件和到账确认' },
      { path: 'patterns/service', when: '查看真实的服务征询与方案写法' },
    ],
  },
  'diagnostics/repair': {
    title: '修补原稿、补事实与查提交回执',
    kind: 'diagnostic',
    text: `invalid：按诊断的行列、提示和 guide 缩小改动。已有 editId/editVersion 时，以新 operationId 提交 edits:[{find,replace}]，find 必须匹配当前稿件中唯一片段。patch.version 要用宿主当前版本；收到 repairBlocked 或相同错误未推进时停止机械重试，不整稿重发。
新写且明确标注模拟的步骤缺样本时，按诊断补具体 asOf 或 values 字段；遵守已知约定，只填缺失的演练输入或观察，不填派生值。needs_facts：转达具体业务问题，核实原件后再修，不用模拟替代实际或已有记录。needs_approval：核对提案和影响，等有权宿主裁决，聊天正文不授予权限。stale：拿到新基线再核对引用。unknown：用 inspect(view:operation) 查原操作的回执，不重发写入。
preview 和候选试跑不保存。用户确认要保存时，基线未变可用原程序和当前 base 申请 apply，不强制再预览；基线变更先重新核对。只有 committed 表示已保存。`,
    related: [
      { path: 'diagnostics/syntax', when: '错误指向字符、语句或函数' },
      { path: 'diagnostics/references', when: '错误指向目标、字段或引用' },
      { path: 'diagnostics/semantics', when: '错误指向类型、规则或结构' },
      { path: 'diagnostics/evidence', when: '错误指向凭证责任方或履约依据' },
      { path: 'eml/assembly', when: '明确模拟步骤所缺的输入或观察值' },
      { path: 'methods/rehearsal', when: '区分候选预览与正式回放' },
    ],
  },
} satisfies GuideDocuments<'diagnostics'>;
