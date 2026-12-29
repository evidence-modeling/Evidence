import { button } from './settings.mjs';
import { readReceipt } from './receipt.mjs';

export async function finishTurn(page, { signal }) {
  const region = page.getByRole('region', { name: 'AI 指令', exact: true });
  const thread = region.getByRole('region', {
    name: '画布 AI 对话',
    exact: true,
  });
  const receipt = await readReceipt(page);
  signal.throwIfAborted();
  if (await button(region, '展开对话').isVisible())
    await button(region, '展开对话').click();
  await thread.waitFor();
  return { thread, receipt };
}

export async function ask(page, prompt, { signal }) {
  const region = page.getByRole('region', { name: 'AI 指令', exact: true });
  await region
    .getByRole('textbox', { name: '业务场景', exact: true })
    .fill(prompt);
  signal.throwIfAborted();
  await button(region, '发送').click();
  return finishTurn(page, { signal });
}
