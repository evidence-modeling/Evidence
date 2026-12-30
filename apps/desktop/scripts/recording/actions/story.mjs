import assert from 'node:assert/strict';
import {
  enterBusiness,
  enterEngineering,
  showStoryDetails,
} from '../runtime/desktop.mjs';

export async function waitForStory(d, id, title) {
  assert.match(id, /^[a-z0-9][a-z0-9._-]*$/);
  await d.page.locator('[data-flow-id="' + id + '"]').waitFor();
  // The canvas and title can switch while the CLI is still projecting steps.
  await d.story
    .and(d.page.locator('[aria-busy="false"]'))
    .getByRole('heading', { level: 1, name: title, exact: true })
    .waitFor({ timeout: 60000 });
}

export async function selectStory(d, id, title) {
  await enterEngineering(d.page);
  const flows = d.page.getByRole('region', { name: '履约详情导航' });
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await d.click(
    flows.getByRole('treeitem', { name: new RegExp(`^[^·]+ · ${escaped} · `) }),
  );
  await waitForStory(d, id, title);
  await enterBusiness(d.page);
}

export async function focusStep(d, name) {
  await showStoryDetails(d.page);
  const button = d.story.getByRole('button', { name, exact: true });
  await button.scrollIntoViewIfNeeded();
  // The row contains other controls, so activate its own disclosure by keyboard.
  if ((await button.getAttribute('aria-expanded')) !== 'true')
    await button.press('Enter');
  await d.story
    .getByRole('button', { name, exact: true, expanded: true })
    .waitFor();
}

export async function assertInterrupted(d, expected) {
  const interrupted = d.story.getByRole('region', {
    name: '后续故事中断',
    exact: true,
  });
  await interrupted.scrollIntoViewIfNeeded();
  const items = await interrupted
    .getByRole('list', { name: '中断步骤' })
    .getByRole('listitem')
    .allInnerTexts();
  assert.deepEqual(items, expected);
  return items;
}
