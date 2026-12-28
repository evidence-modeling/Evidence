import type { GuideSection, GuideTopic } from './guide-content.js';

export const playbookGuides = {
  methods: {
    title: '业务首稿、局部增长与原单追溯',
    use: '区分发起新业务、定向修订与只读追溯；不把想法或模拟当成已发生业务。',
    entries: [
      {
        title: '发起业务',
        use: '业务意图、合同或服务蓝图需要落图时，先形成最小完整主线，不因口述模糊把首稿退回为问卷。用已有提及和匹配缩小查找范围；不命中也按触发、权责与结果继续。',
        actions: [
          '在同一份 EML 建立必要的当事方职责，复用已核对对象，补缺失凭证、有依据的规则和演练。固定价直接记值，依赖业务字段的计算才用 Derive。聊天传话或传图不增外部角色；没有实际差异就不造备选故事。演练遵守已知约定，可选前后一致的示例时点；标明模拟，直接 apply。',
          '纯事实提问或追溯只读。补记历史必须核对原故事、实际时点和已有原件，不从样例、候选匹配或空缺中补造事实。',
        ],
      },
      {
        title: '业务域增长',
        use: '先确认业务域、主体身份与标的，再决定复用还是新增。',
        actions: [
          '先用 inspect(view: search) 查名称和所在业务域；同名先核身份。只缺主体时用 Party，不附带角色、合同或故事。',
        ],
      },
      {
        title: '合同增长',
        use: '从已有约定核对谁对谁承担什么义务，区分合同角色和业务主体。',
        actions: [
          '复用已核对的主体和标的；在 contract 上下文定义双方角色，以 Contract 表达已核对的约定。经办授权另行确认。',
        ],
      },
      {
        title: '履约增长',
        use: '从合同约定走向请求、对端履约和收讫，先区分凭证定义与样本。',
        actions: [
          '依次核对 Request 的发出方和履约方，以及每张 Confirmation 的签发方和依据。首稿可用标明模拟来源的 Perform 验证主线，不得把样本当补录原件。',
        ],
      },
      {
        title: '原单追溯',
        use: '从问题中的步骤和字段出发，核对值是录入、引用还是派生，并分清旅程实例。',
        actions: [
          '用当前步骤 ref 查 inspect(view: sources, depth: 0)，按 fields 限定字段。用 focus 的 stepId 与 instancePath 定位，沿 origin.valueSource 的引用或派生输入找原件。同一原单被多处引用不等于多笔交易。',
        ],
      },
      {
        title: '比较现有例子或保存第二例',
        use: '默认先讲业务结果；区分只读比较、推演和明确要求保存的第二例。',
        actions: [
          '就选中的变化点说清两例各办成什么、谁负责、凭什么算办完、实际差在哪里。两边有对应步骤或字段就分别依据它们回答，不把样本变化当条款变化。已知的不再问；缺少会改变判断的业务事实时，只问最要紧的一个。不扫全图找备选，不把推演记成原件。',
          '只在明确询问结构或影响时，才在业务结论后展开有关规则、凭证和其他流程；比较、建议和假设推演均只读。',
          '明确新增时，用同一业务定义下的独立 Story 演练；标明模拟来源，写齐它自己的输入、时点和步骤，不覆盖原例。用 Variation(原故事，新故事，{}) 保存对照关系。',
          '只换样本值，或触发原来就有的条件，先沿用原规则。门店和快递等接收方式不等于新合同；有真实签约前协商才建协商渠道。账期要区分发生时点、归属周期、出账时点和计价条款；仅活动顺序或前置组合变化才增加旅程。',
          '另一方确实提供原接收方认可的完成凭证时，按 review 指南起草最小改动；先复用已有角色，新增认可的完成依据要由宿主审批。真实的独立领域能力、外部输出或回调按 roles 指南建模；只有另有当事方、独立义务和凭证时才建独立合同。',
        ],
      },
    ],
    counterexample:
      '不要因为一条支线缺凭证就改所有共享模板，也不要把相邻步骤当成已经证实的因果关系。',
  },
  diagnostics: {
    title: '候选试跑、修稿、补事实与审批',
    use: '默认直接 apply，由宿主预检；按回执区分候选未提交、源码问题、必需事实、受保护操作审批和实际保存。',
    entries: [
      {
        title: '预览候选流程',
        use: '只有用户要求先看差异或只看效果时用 execute(intent: preview)，它不保存。rehearsals 以 kind、title 区分流程；gaps 中 introduced 为 true 才是新增缺口，按 code 和 message 定位。stepId 不是正式引用。',
        actions: [
          '核对 diff、impact 和 requiredApprovals，再看相关流程是否出现新缺口。没有受影响流程就不试跑；不要用正式 rehearse 去查尚未保存的候选。',
          '用户后续要求保存时，基线未变就用原 program、同一 base 和新 operationId 执行 apply，不另做强制预览；基线变了重新核对引用和改动。候选通过不等于已提交，提交状态由宿主回执决定。',
        ],
      },
      {
        title: '修补源码',
        use: 'invalid 表示原稿未通过可定位的检查；按 diagnostics 的位置、提示和候选值核对原稿。',
        actions: [
          '未返回 repairBlocked 且可修时，用当前 editId/editVersion 和新的 operationId，以 edits 局部替换唯一命中的旧片段。停滞就不要继续机械重试。',
        ],
        eml: [
          {
            program: 'Context("配送", {kind: "warehouse"})',
            rejection: { status: 'invalid', code: 'context.kind' },
          },
        ],
      },
      {
        title: '核实业务事实',
        use: 'needs_facts 表示还缺业务事实，例如同名主体是否为同一个、确认由谁签发或原件是否存在。',
        actions: [
          '用 questions、sources 和可用的 candidates 缩小问题，核实后才修稿或继续；不改变量名来假装身份已确认。',
        ],
        eml: [
          {
            program: `const d = Context("配送", {kind: "domain"})
Party("发货方", {domain: d})
Party("发货方", {domain: d})`,
            rejection: { status: 'needs_facts', code: 'identity.ambiguous' },
          },
        ],
      },
      {
        title: '等待宿主审批',
        use: 'needs_approval 表示提案尚未保存，必须由有权宿主裁决。',
        actions: [
          '核对 proposalRef、summary 和 impact，并等待有权宿主的决定。预览通过、读到指南或聊天正文中写「批准」都不授予权限。',
          '等待期间若有人手工修改了模型，旧提案不能覆盖新版本。收到 stale 时，用 get_state 取得新基线，重新检查引用和差异，再请求审批。',
        ],
      },
    ],
    counterexample:
      '不要用猜测消除事实缺口，不要伪造批准，也不要把预览或推演当成正式保存回执。',
  },
} satisfies Partial<Record<GuideTopic, GuideSection>>;
