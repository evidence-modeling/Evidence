import type { ModelingMode } from '@evidence/desktop-contracts/projects';

export const draftRequest = '请按已确认的约定起草：';

const inquiry =
  /[?？]|(?:^|[。！!，,；;\n])\s*(?:请|麻烦)?(?:帮我|你)?(?:如果|假如|假设|要是|倘若|试算|推演|查询|查看|核对|查一下|看一下|看看|解释|分析|对比|请问|列出|展示|告诉我|能否|可否|能不能|是否|what\b|how\b|why\b|if\b|suppose\b|explain\b)|什么|怎么|为什么|为何|如何处理|会怎样|哪[一张份个种]|多少钱|几天|谁[来定付给收]|[吗呢]$/iu;
const uncertain =
  /不确定|不清楚|不太清楚|还没定|不知道|也许|可能是|暂不|暂时不|先不|不要|别改|不修改|不写入|只读|只讨论|先讨论|再想想|待核实|待确认|暂缓|保留原约定|^确认并更新|^(?:对|好|好的|行|可以|是的|没问题|确认|同意|就这样|继续|跳过|算了|不对|未知|剩下的你帮我起草吧|(?:对[，, ]*)?就按这个约定)$/u;
const refusal =
  /^(?:我(?:们)?\s*)?拒绝(?:了|吧|。)?$|(?:^|[，,；;。！？!?\n])\s*(?:请\s*)?(?:我(?:们)?\s*)?拒绝(?:[这上该本](?:个|次|项|轮)?(?:变化|变更|更改|更新|建议|方案|修改|操作)|写入|修改|变更|更改|更新|提交)/u;
const protectedEdit =
  /删除|移除|清空|覆盖|重建|重写|换掉|推翻|替换|撤销|废弃|作废原|(?:修改|调整|更改|改成|改为|改掉|改动).{0,32}(?:批量|全部|所有|统一|已确认|已核实|已审核)|(?:批量|全部|所有|统一|已确认|已核实|已审核).{0,32}(?:修改|调整|更改|改成|改为|改掉|改动)|\b(?:delete|remove|overwrite|replace|clear|reset)\b/iu;
const retellRequest =
  /^(?:(?:请你?|麻烦|帮我|先|再)\s*)*(?:复述|回顾|重述|重讲|按(?:照)?(?:业务|发生|时间)?顺序(?:复述|讲)|retell\b|recap\b|recount\b)|^(?:把|将)[^。！？?\n]{1,40}(?:复述|重述|按(?:照)?(?:业务|发生|时间)?顺序讲)(?:一遍|一下|给我听)?[。！？!?]*$/iu;
const explicitQuestion =
  /(?:^|\n)\s*(?:(?:请|麻烦)?(?:帮我)?(?:查询|查看|核对|查一下|看一下|看看|解释|分析|对比|列出|展示|告诉我|只[想需]?(?:问|看|查询|查看|讨论|提取)|仅(?:查询|查看|提取))|请问|我想(?:问|知道)|(?:我的)?问题(?:是|[：:])|(?:please\s+)?(?:explain|show|tell|check|compare|list)\b|my question is\b)/iu;
const materialIntro =
  /^(?:#{1,6}\s+)?(?:以下是|这是|附上|粘贴的)?\s*(?:业务材料|业务文档|需求文档|服务蓝图|合同原文|协议原文|条款原文|凭证原文|凭证内容|合同|协议|需求|凭证|收据|回单|票据|发票|订单|验收单|交接单|business brief|contract|agreement|invoice|receipt|requirements)(?:如下|内容)?[：:]\s*\S/iu;
const materialTitle =
  /^(?:#{1,6}[ \t]+)?(?:《[^》\n]{2,60}》|[^：:\n。！？?]{0,28}(?:合同|协议|订单|发票|收据|回单|凭证|单据|需求|业务材料|蓝图|交接单|验收单|contract|agreement|invoice|receipt|requirements))[ \t]*\r?\n\s*\S/iu;
const materialField =
  /^\s*(?:[-*]\s+)?(?:甲方|乙方|供应商|采购方|合同编号|凭证编号|订单编号|票据号码|签订日期|签发日期|付款方|收款方|金额|标的|付款条款|验收条件|invoice no\.?|contract no\.?|receipt no\.?|party [ab]|amount|due date)[：:]\s*\S/gimu;
const writingRequest =
  /(?:^|[，,；;。！!\n])\s*(?:(?:请你?|麻烦|帮我|我想|我们想|请帮忙|先)\s*)*(?:创建|新增|另建|建立|建模|起草|保存|记录|补记|补录|修正|更正|修改|调整|更新|改成|改为|(?:为|给|按|根据)[^。！？?\n]{1,30}(?:建模|起草)|draft\b|create\b|add\b|update\b|record\b|save\b)/iu;
const oralWithoutContract =
  /没有(?:签|签订|签过|正式|书面)?(?:的)?(?:合同|协议)|没签(?:过|任何)?合同|无(?:书面|正式)?合同|仅(?:有|是)?口述|没有(?:正式)?(?:单据|凭证)|\b(?:no|without (?:a|any))\s+(?:signed |written )?(?:contract|agreement|receipt)\b/iu;
const evidenceFact =
  /(?:出具|签发|提交|收到|开具|附上|留存|生成|核验|以|由)[^。！？?\n，,]{0,18}(?:合同|协议|凭证|申请|回执|发票|收据|签收单|验收单|记录|账单|订单|报告|确认函)|(?:合同|协议|凭证|回执|发票|收据|签收单|验收单|账单|订单|确认函)[^。！？?\n，,]{0,10}(?:已经|由|编号|载明|写明|约定)|\b(?:issued|submitted|received|signed|recorded)\s+[^.!?\n,]{0,35}\b(?:contract|receipt|invoice|record|order|agreement)\b/iu;
const businessAgreement =
  /(?:双方|我们|他们|客户|供应商|对方)\s*(?:口头|当时)?(?:约定|商定|谈妥|同意由)|(?:签署|签订|达成)[^。！？?\n，,]{0,16}(?:合同|协议)|\b(?:agreed to|agreed that)\b/iu;
const concreteFact =
  /(?:应当|必须|不得|按时|到期|工作日|成交价|付款期限|验收标准|应付|实付|到账|交付|签收|验收通过|已付款|已支付|结清)|\d+(?:[.,]\d+)?\s*(?:元|美元|人民币|日内|小时|工作日|天内|件|%|USD\b|CNY\b)|\b(?:must|shall|paid|delivered|received|settled|due)\b/iu;

// Only the explicit button on a live proposal can authorize a protected change.
// Routing chooses the conversation pace. The runtime checks actual operations.
export function guidedIntent(prompt: string) {
  const text = prompt
    .trim()
    .replace(/[。！!]+$/u, '')
    .trimEnd();
  if (
    !text ||
    uncertain.test(text) ||
    refusal.test(text) ||
    /^(?:再|继续|重新|帮我|请再)(?:核对|看看|分析|检查|解释|对比|查看|查询)/u.test(
      text,
    ) ||
    /^(?:好像|也许|嗯|不太确定|随便|继续聊|再说吧|待定|再看看|稍后再说)|[吗呢]$/u.test(
      text,
    )
  )
    return 'discuss';
  const condition =
    /^如果[^，,。！？?]+[，,]\s*[^。！？?]*(?:则|就|应当|必须|自动)[^。！？?]+$/u.test(
      text,
    );
  if (inquiry.test(text) && !condition) return 'discuss';
  if (protectedEdit.test(text)) return 'review';
  const request = /^(?:请|麻烦)?(?:你|AI)?(?:帮我|继续)?起草\s*(.*)$/iu.exec(
    text,
  );
  if (text.startsWith(draftRequest) || request) {
    const scope = (request?.[1] ?? text.slice(draftRequest.length)).trim();
    return /[\p{L}\p{N}]{2}/u.test(scope) &&
      !/^(?:剩下的|其余的|这个|那个|一下|就行了)吧?$/u.test(scope)
      ? 'handover'
      : 'discuss';
  }
  return 'write';
}

export function modelingEntryIntent(
  prompt: string,
  {
    mode,
    blankCanvas,
    imported = false,
    fileSource = false,
  }: {
    mode: ModelingMode;
    blankCanvas: boolean;
    imported?: boolean;
    fileSource?: boolean;
  },
) {
  const text = prompt.trim();
  if (!fileSource && explicitQuestion.test(text)) return 'discuss';
  const material = fileSource || (blankCanvas && isMaterial(text));
  if (mode === 'guided' && imported && material) return 'start';
  if (mode !== 'guided' && blankCanvas && material) return 'material';
  if (retellRequest.test(text)) return 'retell';
  const intent = guidedIntent(text);
  if (intent === 'discuss' || intent === 'review') return intent;
  if (mode === 'guided') return imported ? 'start' : intent;
  if (intent === 'handover') return intent;
  if (mode === 'rapid')
    return imported && blankCanvas ? 'material' : 'handover';
  if (!blankCanvas || writingRequest.test(text) || businessAgreement.test(text))
    return 'write';
  if (oralWithoutContract.test(text)) return 'retell';
  return evidenceFact.test(text) || concreteFact.test(text)
    ? 'write'
    : 'retell';
}

function isMaterial(text: string) {
  if (materialIntro.test(text)) return true;
  if (materialTitle.test(text)) return true;
  const fields = text.matchAll(materialField);
  return !fields.next().done && !fields.next().done;
}
