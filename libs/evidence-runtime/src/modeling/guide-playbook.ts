import type { GuideDocuments } from './guide-content.js';

export const playbookGuides = {
  'methods/first-draft': {
    title: '从材料到最小完整首稿',
    kind: 'guide',
    text: `1. 按原话从触发到结果组织 BusinessStory。先看谁做了什么，是否真的需要系统执行。普通经历或信息不足时原话写入 Narrate，即使没有系统步骤也可保存，不称为已验证。材料否定的做法不建，发生顺序不是强制条件。draftingContext 仅供查找，不是事实；复用核实过的对象，冲突时保留已确认内容并指出冲突。
2. 先认主体和职责，同一 Party 按情境担任角色，读者可直接作为订阅买方。资源的浏览、使用和维护放 DomainStory；有明确约定、交付、证明或查阅凭证才用 FulfillmentStory。用 Scene 按需交替组合，实际交接用 inputs 和 bindings 引用同一实例。若承诺止于开通会员，确认开通后即已履约；以后凭权益阅读不必每次都签发凭证。查详情不要求开放集合，读者不因此获得写权限。不要为演练虚构上游创建或为技术依赖编写额外查询。
3. 公开标价写 Product 的 price，不是定向报价。只有正式征询、响应或要约才用 pre_contract 和相应 Channel；不把交易之前的活动一律当成协商。核对真实输入、责任角色及必要凭证；activity 写动作，narration 交代参与方。模拟履约用稳定 ID、带时区 asOf 和实际依据 basedOn；只模拟已有操作的样本，不伪造历史或增加真实截止规则。计算才用 Derive，派生值不手填。
只为有依据的守卫编写拒收反例；只登记影响权责、金额、期限或放行的未决口径。有具体字段争议才用实际步骤举证，不编额外事实。默认直接提交一次 apply；只有明确想先看才预览。`,
    related: [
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
    text: `围绕已选故事回答：两边谁负责、办成什么、凭什么算完成，只看选中的变化点。只问差异或假设则不写；有明确保存请求才新增独立可回放示例，用 Variation 关联且保留原例。只改样本就沿用合同、角色和规则。
接收方式不同不等于新合同；确有签约前协商才建渠道。涉及账期时分清发生时点、归属周期、出账时点和计价条款。只有实际新旧提供方及接收范围都已核对，才在明确选定的演进中变更依赖；优先复用已有凭证角色，新增认可范围交由宿主审批。`,
    related: [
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
