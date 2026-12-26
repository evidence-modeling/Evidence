import { describe, expect, it } from 'vitest';
import { guidedIntent, modelingEntryIntent } from './guidedIntent';

describe('guided input', () => {
  it.each([
    '为什么要有订阅订单？',
    '如果没有付款会怎么样？',
    '假设客户没有付款。',
    '把付款期限改成 24 小时会怎样？',
    '不要把付款期限改成 24 小时。',
    '对，就按这个约定，但这次先别改。',
    '对，就按这个约定。',
    '确认并更新：\n把天数改为4天\n影响范围：全部',
    '剩下的你帮我起草吧。',
    '请帮我起草一下。',
    '起草这段流程需要什么？',
    '这个我还不确定。',
    '我拒绝。',
    '拒绝本次更改。',
  ])('keeps %s read-only', (prompt) => {
    expect(guidedIntent(prompt)).toBe('discuss');
  });

  it.each([
    '价格是编辑定的。',
    '如果到期仍未付款，订单就自动作废。',
    '把付款期限改成 24 小时。',
    '到账是 199 元。\n账单应付也是 199 元。',
    '专栏编辑林青给《如何落地业务建模》报价 199 元。',
    '账单引用订单成交价。',
    '另一笔预订，陈先生在两小时后拒绝了申请。请保留主例，另建一个拒绝的故事。',
  ])('drafts %s without an approval turn', (prompt) => {
    expect(guidedIntent(prompt)).toBe('write');
  });

  it.each([
    '把原来的支付流程全部换掉。',
    '把全部订单的付款期限改成 24 小时。',
    '将已核实的最低验收量改为 30 件。',
  ])('asks for impact review before %s', (prompt) => {
    expect(guidedIntent(prompt)).toBe('review');
  });

  it('hands off a named scope', () => {
    expect(guidedIntent('请帮我起草客户付款流程。')).toBe('handover');
  });
});

describe('automatic modeling', () => {
  const empty = { mode: 'automatic', blankCanvas: true } as const;

  it.each([
    ['合同原文：买方在验收后三日内付款。', 'material'],
    ['# 交接单\n工段：包装\n领取方：仓储组', 'material'],
    ['付款方：文创工作室\n收款方：场地方\n金额：400 元', 'material'],
    ['客户交回登记表，管理员在当天签发回执。', 'write'],
    ['验收通过后两天内付款。', 'write'],
    ['昨天我把实物摆到台上，老师在后面转了一圈。', 'retell'],
    ['没有书面合同，我给他付了 400 元。', 'retell'],
    ['我们没签合同，师傅随后把交接记录拿给我看。', 'retell'],
    ['双方口头约定，主管接到通知后负责检查。', 'write'],
    [
      '另一笔预订，陈先生在两小时后拒绝了申请。请保留主例，另建一个拒绝的故事。',
      'write',
    ],
    ['请先复述我们刚才那段。', 'retell'],
    ['看一下现有模型里的付款约定。', 'discuss'],
    ['如果客户没签收会怎样？', 'discuss'],
    ['合同原文：买方在验收后三日内付款。\n\n请问哪天到期？', 'discuss'],
    ['合同原文：买方收到验收单后付款。\n问题：应先开票吗？', 'discuss'],
    ['帮我看看这份合同。\n甲方：外包方\n金额：400 元', 'discuss'],
    ['把已核实的款项从 400 元改为 500 元。', 'review'],
    ['请帮我起草仓库交接流程。', 'handover'],
  ])('routes %s to %s', (prompt, route) => {
    expect(modelingEntryIntent(prompt, empty)).toBe(route);
  });

  it('drafts an uploaded document with embedded questions', () => {
    expect(
      modelingEntryIntent('请问修改期限？\n这是归档的项目问答。', {
        ...empty,
        imported: true,
        fileSource: true,
      }),
    ).toBe('material');
  });

  it('uses ordinary factual follow-ups on an existing model', () => {
    expect(
      modelingEntryIntent('下午改由维修主管交给仓库。', {
        ...empty,
        blankCanvas: false,
      }),
    ).toBe('write');
  });
});
