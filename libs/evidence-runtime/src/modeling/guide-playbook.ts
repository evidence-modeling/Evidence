import type { GuideDocuments } from './guide-content.js';

export const playbookGuides = {
  'methods/first-draft': {
    title: '从业务事实到可审核的首稿',
    kind: 'guide',
    text: `1. 一句话也能起草。先用经办人的话说清这笔生意因何开始、谁把什么交给谁、做到哪里才算结束。逐项保留用户说的范围、先后、否定与例外，复用已核实的对象和已确认口径。匹配和示例只提供线索；有冲突就指出，不擅改、不让用户先答一套问卷或选技术分类。
2. 先做一笔最小但完整的正常模拟。用商业常识补足让每项承诺成立、履行、完成所需的交接；如原话同时有发布、购买和分成，就把发布者、购买者、平台的经历连到实际交付和结算结果，不止写下单。没有说过或不需要的周边业务不扩建。用 methods/four-color 向上查依据，methods/fulfillment 向下核对责任；领域操作与经营权责可以并存。
3. 给模拟案例配具体的人、标的、可区分的单号、相容的数量金额和带时区的时点。故事标 provenance:"simulation"，只在输入处给样本，复用原件并让规则算出结果。例名、演练日期和单笔样本不逐项提请确认。普通交接可随全例审核；自行暂定且改变权责、金额、期限或放行的来源与规则，按 eml/review 在同一稿用 Assume 绑定相关故事或步骤，写清暂按什么、为什么不确定、备选做法会改变什么。比如已确认每月结算，只把推定的收入基数和分成比例列为待确认，不再问周期。不得自批或以保存、演练通过代替确认。
4. 用 methods/storytelling 和 eml/scenes 表达全程。提交前按同一实例核对起因、交接、完成凭据、所有计算输入和明确的例外。保留能成立的主线，不能执行的部分说明卡在哪一步；只依据宿主检查和实际回放讲结果。答复区分原有约定、模拟补全、待确认选择、追溯缺口和待讨论后果。只有主线也无法合理建立时才先问最影响结果的一个问题。补录历史另需原件和真实时点，不能照此补样本。`,
    related: [
      { path: 'methods/four-color', when: '追查来源、分支和业务边界' },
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
  'methods/four-color': {
    title: '四色法：从一笔业务追到每个值的出处',
    kind: 'guide',
    text: `从收付款、交付、取得权益、工作成果、成交、分成或退款等关键时点出发。找当时的凭证、签发与负责的角色、实际主体和标的。逐项问“这笔的金额、数量、比例、范围和时间依据什么？”沿每条来源继续追，直到各自有可解释的终点：
- 引用前序原件，定位到具体业务、版本、步骤和字段。查已有模型时沿 inspect sources 的 origin.instancePath、valueSource.ref 和 field 逐层核对，按 nextCursor 翻页。应付查本笔订单；若采纳正式报价，再查实际采纳的那版报价及签约时锁定的条件。签约前凭证与签约后条款分开，不把合同字段直接指向签约前情境。相同金额、同名、同类型或相邻都不足以认定同一笔；不得以后出的原件或现价倒推历史。
- 计算值查 valueSource.rule 和 inputs，逐支追到实际使用的原件，不能只列绑定名。总额追数量和成交单价；分成既追协议比例，也按期间和归属逐笔核对计入的实收，注明排除的记录，同一原件不重复累加。按 eml/money、eml/rules 建 Derive 并绑定来源步骤，不把计算结果抄成独立输入。遇到同一路径回到原字段、输入无法解析或多份同等依据无法区分，停在该处指出问题，继续查其他分支。
- 首次由有权的人输入并说明业务含义（如编辑签发报价时首次定价）、合同原始约定、明确的人工核定人和结果凭证、已指明外部能力及输出（如 ERP 核定额）都可终止。不再虚构调研、外部系统内部算法或更早的合同。外部观察的模拟样本不证明实际调用成功。
- 追到一半，已有业务依据支持合理推定时，补模拟前序和规则，用 Assume 登记关键选择后暂停，不能当作已确认。只知内部特殊算法，不编公式；若有核定人可暂按其核定结果演练并登记待确认。连负责方或来源都无法合理判断时，明确保留哪一笔、哪张凭证、哪个字段缺什么、影响哪个结果，在 unresolved 中说明；不以零、随意输入、假原件或循环引用填平缺口。`,
    related: [
      { path: 'concepts/evidence', when: '核对实际原件的责任和身份' },
      { path: 'patterns/pricing', when: '从成交价追到报价或原始条款' },
      { path: 'patterns/third-party', when: '核对外部系统边界' },
      { path: 'eml/money', when: '从成交数量和单价计算应付，或按协议分成' },
      { path: 'eml/rules', when: '用字段表达计算依赖' },
      { path: 'eml/review', when: '登记暂定来源与选择' },
    ],
  },
  'methods/fulfillment': {
    title: '从约定追到履约结果',
    kind: 'guide',
    text: `按每项约定核对当事方、触发、请求方、责任方、交付物、期限和完成依据。Contract 记约定，Request 记谁要求谁办理，Confirmation 由履行方出具；接收方另有签收或验收责任时再接相应确认。交付与验收、付款与实收分别举证，不用一方的单据替另一方作证。
例如订单确定成交条件，卖方出账，买方付款，卖方核实到账；若约定到账后申请开通，用同笔实收作申请依据，绑定该申请的权益写入及开通回执。按原文确定承诺到哪里，不把这条示例链当作所有订单的前置条件。
核对每一步的字段来源和实际依据。Perform、ChangeStep 的 values 只填独立输入和必要外部观察；上游引用、系统时标和派生值不手抄。按约定用 Derive 或 Deadline，改源后重算。实收不能从应付代填。
先把正常履约主线走到约定结果。原文已给的拒收、逾期、部分履约、补偿等例外直接按条件建模，有依据的守卫配本笔可提交的拒收反例。再逐个 Request 检查未完成或未按时完成会影响谁；后果未知就留待后续讨论，不阻塞正常模拟，不从缺失回执推断违约、处罚或免责，不把未知后果当作已有方案登记或自行批准。`,
    related: [
      { path: 'methods/four-color', when: '从交付结果反查依据' },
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
    text: `领域故事讲述（Domain Storytelling）只负责表达，不决定业务归属、权限或义务。用经办人熟悉的语言按时间讲“谁对什么做了什么，结果如何”。BusinessStory 串起全程；考虑、闲谈或依据不足的片段用 Narrate 保留原话，不能当成已验证操作。缺少交易细节不丢掉整段经历。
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
      { path: 'methods/four-color', when: '沿原件和每项计算输入递归核对' },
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
