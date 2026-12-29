import { enterEngineering } from '../../scripts/recording/runtime/desktop.mjs';

export async function openRenameForm(page, node) {
  await enterEngineering(page);
  // Enter can navigate a story step instead of selecting its underlying object.
  await node.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '选择对象', exact: true }).click();
  const name = '重命名对象名称';
  await page
    .getByRole('group', { name: '对象操作' })
    .getByRole('button', { name })
    .click();
  return page.getByRole('dialog', { name });
}
