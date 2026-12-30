import type { GuideDocuments } from './guide-content.js';

export const playbookGuides = {
  'methods/first-draft': {
    title: '从业务事实到可审核的首稿',
    kind: 'guide',
    text: `1. 先分析业务，再讲故事。保留原话中的人物、先后、否定和例外，不从模板倒推交易。draftingContext 中的匹配、问题和已有对象只是检索线索；核实身份和归属再复用。冲突时保留已确认内容，指出分歧。示例的金额、期限和流程不能覆盖本笔材料。
2. 用四色法从关键时点或事件追到凭证、角色、主体和标的。逐项核对数量、金额、时点的输入、上游原件和计算规则。按 concepts/context 划清业务边界，用 methods/fulfillment 查明谁对谁负什么责任、凭什么算完成。涉及定价查 patterns/pricing，涉及外部系统查 patterns/third-party；不让用户选择技术分类。
3. 先完成能成立的正常案例。商业常识可补相容的模拟环节和样本，不能覆盖明确说法、授予权限、伪造历史或替用户确认条款。只登记会改变权责、金额、期限或放行的未决口径；区分待确认的暂定方案和请求未完成时待讨论的后果。已知异常按原文建，有具体字段争议才用本笔步骤举证。
4. 用 methods/storytelling 和 eml/scenes 表达整段经历。让正向模拟能按同一笔业务追到结果；有依据的守卫用实际输入构造拒收反例。按宿主检查和回放结果说明已覆盖部分、待核实事项与缺口。`,
    related: [
      { path: 'concepts/context', when: '区分领域能力和经营权责' },
      { path: 'methods/fulfillment', when: '逐项查明义务和完成依据' },
      { path: 'patterns/pricing', when: '判断定价与成交的依据' },
      { path: 'patterns/third-party', when: '核对外部系统的业务责任' },
      { path: 'methods/storytelling', when: '用一个故事表达业务全程' },
      { path: 'eml/scenes', when: '从原话分幕、接入领域资源或续编原故事' },
      {
        path: 'concepts/roles',
        when: '判断谁承担职责、什么是权益、谁只提供计算',
      },
      { path: 'patterns/repair-return', when: '需要完整的可执行模拟首稿' },
      { path: 'patterns/procurement', when: '采购、供货交接与验收' },
      { path: 'patterns/sales', when: '销售应付、付款和实收' },
      { path: 'patterns/service', when: '服务征询、签约与履约' },
      { path: 'eml/assembly', when: '需要故事、时点和步骤签名' },
      { path: 'eml/money', when: '需要标价、金额输入或派生计算' },
      { path: 'eml/fulfillment', when: '需要合同、请求和凭证签名' },
      { path: 'eml/review', when: '需要登记假设或争议' },
    ],
  },
  'methods/fulfillment': {
    title: '从约定追到履约结果',
    kind: 'guide',
    text: `按每项约定核对当事方、触发、请求方、责任方、交付物、期限和完成依据。Contract 记约定，Request 记谁要求谁办理，Confirmation 由履行方出具；接收方另有签收或验收责任时再接相应确认。交付与验收、付款与实收分别举证，不用一方的单据替另一方作证。
例如订单确定成交条件，卖方出账，买方付款，卖方核实到账；若约定到账后申请开通，用同笔实收作申请依据，绑定该申请的权益写入及开通回执。按原文确定承诺到哪里，不把这条示例链当作所有订单的前置条件。
核对每一步的字段来源和实际依据。Perform、ChangeStep 的 values 只填独立输入和必要外部观察；上游引用、系统时标和派生值不手抄。按约定用 Derive 或 Deadline，改源后重算。实收不能从应付代填。检查请求若未完成或未按时完成会影响什么，不从缺失回执推断违约或处罚。`,
    related: [
      { path: 'concepts/obligations', when: '判断何时形成义务' },
      { path: 'concepts/evidence', when: '核对原件和责任方' },
      { path: 'eml/fulfillment', when: '声明凭证及交付依据' },
      { path: 'eml/assembly', when: '把本笔凭证用于具体步骤' },
      { path: 'patterns/subscription', when: '从付款追到实际权益' },
    ],
  },
  'methods/storytelling': {
    title: '用故事表达同一份业务模型',
    kind: 'guide',
    text: `故事只负责表达，不决定业务归属、权限或义务。用经办人熟悉的语言按时间讲“谁对什么做了什么，结果如何”。BusinessStory 串起全程；考虑、闲谈或依据不足的片段用 Narrate 保留原话，不能当成已验证操作。缺少交易细节不丢掉整段经历。
用 Scene 按需交替引用领域操作 DomainStory 和凭证办理 FulfillmentStory。浏览集合用 List，查看详情用 Read；查资源和查订单分别跟随各自对象，只声明有依据的访问范围。操作与证明结果的凭证分开。实际交接用 inputs、bindings 和步骤引用传递同一实例；先后不等于强制依赖。没有业务需要不补技术查询或虚构上游创建。
续写先核对原幕 id，在原故事补全，不重建、不丢原话。只有装配前置实例或替换提供方才用 AssembleBusinessStory。`,
    related: [
      { path: 'eml/scenes', when: '查询幕、步骤、输入和绑定签名' },
      { path: 'eml/assembly', when: '核对跨故事前置或替换提供方' },
      { path: 'patterns/subscription', when: '交替表达领域操作和履约' },
    ],
  },
  'methods/local-edit': {
    title: '只改选定的对象；从字段追溯原件',
    kind: 'guide',
    text: `先用已带入的当前版本数据。只有引用不明时才按确切名称 search，或从目标流程查 outline；只查某一步时用 inspect({view:"sources",ref,depth:0})，按实际 fields/limit 限定。沿 previous、next 或 valueSource 找相关原件，不把相邻当成因果。同一原单被多处引用不等于多笔交易。inspect 的 nextCursor 沿用原参数，空页不表示事实不存在。
已定位就只动请求中的属性：用实际故事标题、稳定 stepId 和已核实字段改局部样本，不改其他值。先核对重名和范围；只缺主体就在已有领域添加 Party，不附带角色、合同或故事。若改一个实例必须改共享模板，先说明会影响哪些实例，不擅改。`,
    related: [
      { path: 'eml/scenes', when: '按原幕 id 补全叙述或绑定已有系统操作' },
      { path: 'eml/edit', when: '改指定步骤、名称或关系' },
      { path: 'eml/assembly', when: '区分实例和共享模板' },
      { path: 'diagnostics/references', when: '找不到目标或同名不清' },
    ],
  },
  'methods/evolution': {
    title: '沿已有业务域、合同或履约链增长',
    kind: 'guide',
    text: '先定变化层级。业务域增长要核验主体身份和标的归属；合同增长复用已核对的主体与标的，在本合同情境绑定双方职责；履约增长按合同约定补实际请求、对端履约与收讫的定义。仅在新增独立职责、义务或真实能力时增加结构。补记已经发生的交接另需原故事、原件和真实时点，不能用模拟值补齐。',
    related: [
      { path: 'concepts/context', when: '判断应改领域、合同还是签约前情境' },
      { path: 'eml/roles', when: '补明确的当事角色或外部能力' },
      { path: 'eml/fulfillment', when: '增补合同或履约链' },
      { path: 'methods/alternative', when: '实际有第二种做法或要替代依赖' },
    ],
  },
  'methods/alternative': {
    title: '比较两种做法或保存独立第二例',
    kind: 'guide',
    text: `围绕选定变化点说清两例各办成什么、谁负责、凭什么算完成，哪些不同、哪些没变。先说业务结论；只在用户问结构、影响或选定修改时，解释涉及的规则、凭证、依赖和流程。按依据选择最小改动：
- 只换输入、金额、时间或渠道值，沿用合同、规则和角色。区分业务发生时点、归属周期、出账时点和费率；换账期样本不等于改变计价条款。
- 已有分支按实际条件表达。演示守卫拦截用 what_if；保存拒收后的例子只记录已定义的拒收动作或凭证，不把被拒步骤当成功，不改原规则。
- 接收方式不同不等于独立服务合同或签约前协商。涉及报价按 patterns/pricing 判断；涉及能力或独立责任查 patterns/third-party。稳定的跨合同依赖可直接引用，确需替换才考虑角色槽。
- 职责不变而提供方改变，先复用已有角色。选定 roleify_and_invert_dependency 时，核对同一接收方认可另一方实际确认的依据。在同一程序复用凭证角色或从确切直连抽取，再在新装配绑定实际接收步骤，保留原有责任和完成依据。仅在前置、替换或编排变化时按 eml/assembly 装配。
保存独立第二例时新建可单独回放的 FulfillmentStory 和本地 Perform 步骤，不借原例的历史分叉或冒用原件。用 Variation 关联两例，按选定变化填写 kind 和必要的 assembly。`,
    related: [
      { path: 'patterns/pricing', when: '判断是否存在独立签约前条件' },
      { path: 'patterns/third-party', when: '区分外部能力与服务义务' },
      { path: 'methods/rehearsal', when: '不写入地比较已有故事和反事实' },
      {
        path: 'eml/review',
        when: '用 Variation 或 InvertDependency 表达已确认差异',
      },
      { path: 'eml/assembly', when: '需要组合步骤或绑定实际提供槽' },
    ],
  },
  'methods/review': {
    title: '在选定实例上处理审阅',
    kind: 'guide',
    text: `从宿主给出的流程、步骤实例、字段与审阅对象出发，看清改的是一条原件值、一个派生规则、一个待决口径，还是争议上的证据。只讨论时描述真实后果，不写入。先核对原件和已有规则；审阅文字本身不是原件，也不授权。
采纳已提交选择时，围绕改变的权责、金额、期限或放行，在同一 EML 稿维护受影响规则、相应步骤值和有意义的拒收反例；保持正向演练可用，选择状态由宿主随实际改动处理。若影响已确认口径，给一个同笔业务在原、新口径下的结果例子，保留原决定并等待宿主审批。无法隔离实例或证据不够时，说明具体缺口。`,
    related: [
      { path: 'eml/review', when: '登记待决假设、争议或补证' },
      { path: 'eml/edit', when: '只改审阅所选步骤或规则' },
      { path: 'eml/rules', when: '保持公式、守卫和反例一致' },
      { path: 'diagnostics/repair', when: '区分候选、审批和回执' },
    ],
  },
  'methods/rehearsal': {
    title: '候选预览、正式回放与假设比较',
    kind: 'guide',
    text: `只看拟议改动才 preview；据 diff、impact、requiredApprovals 和 rehearsals 核对影响。gaps 的 introduced 为 true 才是新增缺口；其中 stepId 不是工具引用。正式 replay 针对已保存模型。用户同时要求保存和回放时，候选就绪后用本轮 base 和对应目标 ref 请求 replay；deferred 表示宿主将在实际保存后回放，不是已通过。
核对读取时，先查本幕 bindings、targetRef 和 entitlementRef，沿 uses 找写入事实，沿 basedOn 找同笔申请；用 inspect detail 核对资源 access、确认 delivery。只以本次 replay 的 data.steps[].read 说明模拟主体、角色、目标、权益、时点及结果。passed 可能是预期拒绝，集合返回空不等于拒绝；没有实际读取结果就报缺口，不猜具体哪项条件失败。
what_if 在同一已保存基线上改变选定输入、演练时点或某张凭证的缺失情况，不写入。比较同一业务的结果，说明依据与不确定性，不把虚拟值当实际到账、履约或违约。`,
    related: [
      { path: 'concepts/simulation', when: '需要说明模拟和历史的证据边界' },
      { path: 'eml/assembly', when: '定位旅程、实例路径与步骤' },
      { path: 'eml/breach', when: '对比逾期或缺失确认' },
      { path: 'diagnostics/repair', when: '候选无效、等待审批或结果未知' },
    ],
  },
} satisfies GuideDocuments<'methods'>;
