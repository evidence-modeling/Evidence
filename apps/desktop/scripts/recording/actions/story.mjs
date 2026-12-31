import assert from 'node:assert/strict';
import {
  enterBusiness,
  selectStoryTitle,
  storyTimeline,
} from '../runtime/desktop.mjs';

export async function waitForStory(d, id, title) {
  assert.match(id, /^[a-z0-9][a-z0-9._-]*$/);
  await storyTimeline(d.page)
    .and(d.page.locator(`[data-story-id="${id}"]`))
    .getByRole('heading', { level: 1, name: title, exact: true })
    .waitFor({ timeout: 60000 });
}

export async function selectStory(d, id, title) {
  await enterBusiness(d.page);
  await selectStoryTitle(d.page, title, (entry) => d.click(entry));
  await waitForStory(d, id, title);
}

export async function focusStep(d, name) {
  // The accessible sentence may be authored prose. Match the visible actor,
  // verb and document chips in the summary, not a mention in another receipt.
  const summary = d.story.locator('div:has(> [data-story-step-toggle])');
  const button = (
    name === undefined
      ? summary
      : summary.filter({
          hasText:
            typeof name === 'string' ? name.replace(/[《》]/g, '') : name,
        })
  ).locator(':scope > [data-story-step-toggle]');
  await button.scrollIntoViewIfNeeded();
  if ((await button.getAttribute('aria-expanded')) !== 'true')
    await button.press('Enter');
  await button
    .and(d.page.locator('[aria-expanded="true"][aria-current="step"]'))
    .waitFor();
}

export const alternatives = (d) =>
  d.story.getByRole('region', { name: '还有其他情况', exact: true });

export async function openBreach(d) {
  await d.click(
    d.story.getByRole('button', { name: '还有其他情况', exact: true }),
  );
  const panel = alternatives(d);
  await d.click(panel.getByRole('button', { name: '超时与违约', exact: true }));
  await panel.getByRole('combobox', { name: '履约申请' }).waitFor();
  return panel;
}

export async function closeAlternatives(d) {
  const panel = alternatives(d);
  await d.click(
    panel.getByRole('button', { name: '关闭其他情况', exact: true }),
  );
  await panel.waitFor({ state: 'detached' });
  await d.story
    .getByRole('button', { name: '还有其他情况', expanded: false })
    .waitFor();
}

export async function assertInterrupted(d, expected) {
  const interrupted = alternatives(d).getByRole('list', { name: '中断步骤' });
  await interrupted.scrollIntoViewIfNeeded();
  const items = await interrupted.getByRole('listitem').allInnerTexts();
  assert.deepEqual(items, expected);
  return items;
}
