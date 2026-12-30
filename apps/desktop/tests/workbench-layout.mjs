import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  copyFixture,
  treeDigest,
} from '../scripts/recording/runtime/workspace.mjs';
import {
  deliveryButton,
  enterBusiness,
  enterEngineering,
  expandNavigatorGroup,
  openFulfillmentNavigation,
  showStoryDetails,
  workbenchAction,
  workbenchMenu,
} from '../scripts/recording/runtime/desktop.mjs';

export { enterBusiness, enterEngineering, openFulfillmentNavigation };

export async function checkEmptyBusinessRail(page) {
  const rail = page.getByRole('navigation', { name: '业务故事' });
  await rail.getByText('暂无业务故事', { exact: true }).waitFor();
  assert.equal(await rail.getByRole('treeitem').count(), 0);
  assert.equal(await rail.getByRole('region', { name: '履约故事' }).count(), 0);
  return rail;
}

async function directOrderGraph(page) {
  await enterBusiness(page);
  await checkEmptyBusinessRail(page);
  const review = page.getByRole('region', { name: '业务故事', exact: true });
  await review.getByRole('heading', { name: '还没有业务故事' }).waitFor();
  assert.equal(
    await review.getByRole('region', { name: '业务故事复述' }).count(),
    0,
  );
  await review.getByRole('button', { name: '在工程视角查看操作' }).click();
  const stories = await expandNavigatorGroup(page, '履约故事');
  await stories
    .getByRole('button', { name: '直接签约', exact: true })
    .waitFor();
  return stories
    .getByRole('region', { name: '履约详情导航', exact: true })
    .getByRole('treeitem', { name: /^主线 · 直接签约 · / });
}

// Check rendered geometry against the active theme, not the default pixel
// values: sm and md happen to coincide in the first reskin experiment.
export async function checkControl(locator, size, icon = false) {
  const result = await locator.evaluate(
    (el, { size, icon }) => {
      const style = getComputedStyle(el);
      const suffix = size === 'sm' ? '' : `-${size}`;
      const metric = (name) => style.getPropertyValue(`--${name}`).trim();
      const height = metric(`spacing-control${suffix}`);
      return {
        actual: [
          style.height,
          icon ? style.width : style.fontSize,
          style.borderTopLeftRadius,
        ],
        expected: [
          height,
          icon ? height : metric(`text-control${suffix}`),
          size === 'xs' ? '4px' : metric('radius-control'),
        ],
      };
    },
    { size, icon },
  );
  assert.deepEqual(
    result.actual,
    result.expected,
    `${locator}: ${JSON.stringify(result)}`,
  );
  return result.actual;
}

export async function checkStoryDisclosure(page, story) {
  const name = '如果违约或超时';
  const trigger = story.getByRole('button', { name, exact: true });
  const panel = story.getByRole('region', { name, exact: true });
  const colors = async () =>
    trigger.evaluate(async (el) => {
      await Promise.all(
        el.getAnimations().map((animation) => animation.finished),
      );
      const style = getComputedStyle(el);
      const context = document.createElement('canvas').getContext('2d');
      const color = (value) => {
        context.fillStyle = value;
        return context.fillStyle;
      };
      const token = (key) => color(style.getPropertyValue(`--color-${key}`));
      return {
        background: color(style.backgroundColor),
        text: color(style.color),
        hover: token('muted'),
        active: token('accent'),
        primary: token('primary'),
      };
    });
  const closed = await trigger.boundingBox();
  await trigger.hover();
  const hovered = await colors();
  assert.equal(hovered.background, hovered.hover);
  await page.mouse.down();
  try {
    const pressed = await colors();
    assert.equal(pressed.background, pressed.active);
    assert.equal(pressed.text, pressed.primary);
  } finally {
    await page.mouse.up();
  }
  await panel.waitFor();
  await trigger.hover();
  const expanded = await colors();
  assert.equal(expanded.background, expanded.active);
  assert.equal(expanded.text, expanded.primary);
  assert.equal((await trigger.boundingBox()).width, closed.width);
  await trigger.press('Tab');
  await page.keyboard.press('Shift+Tab');
  assert(
    await trigger.evaluate(
      (el) =>
        el.matches(':focus-visible') &&
        getComputedStyle(el).boxShadow !== 'none',
    ),
  );
  await page.keyboard.press('Enter');
  await panel.waitFor({ state: 'hidden' });
}

export async function checkTouchTargets(page, ...groups) {
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Emulation.setTouchEmulationEnabled', {
      enabled: true,
      maxTouchPoints: 5,
    });
    await page.waitForFunction(() => matchMedia('(pointer: coarse)').matches);
    for (const group of groups) {
      await group.first().waitFor();
      const targets = await group.evaluateAll((elements) =>
        elements.map((el) => ({
          label: el.innerText,
          height: el.getBoundingClientRect().height,
          clipped: el.scrollWidth > el.clientWidth,
        })),
      );
      assert(targets.length > 0);
      for (const target of targets) {
        assert(target.height >= 34 && !target.clipped, JSON.stringify(target));
      }
    }
  } finally {
    await session.send('Emulation.setTouchEmulationEnabled', {
      enabled: false,
    });
    await session.detach();
  }
}

async function snapshot(page, name) {
  const dir = process.env.EVIDENCE_LAYOUT_SHOTS;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({
    path: path.join(dir, `${name}.png`),
    animations: 'disabled',
    mask: [page.locator('time:visible:not([data-story-field] time)')],
  });
}

async function checkSettings(page, workspace, width, height) {
  if (workspace) await (await workbenchAction(page, '打开设置')).click();
  else await page.getByRole('button', { name: '打开设置' }).click();
  const dialog = page.getByRole('dialog', { name: '设置' });
  const tabs = dialog.getByRole('tablist', { name: '设置分类' });
  await tabs
    .getByRole('tab', {
      name: workspace ? '交付与契约' : 'AI 模型服务',
      selected: true,
    })
    .waitFor();
  assert.equal(await tabs.getByRole('tab').count(), workspace ? 4 : 2);
  const rect = await dialog.boundingBox();
  assert.equal(rect.width, Math.min(960, width - 32));
  assert.equal(rect.height, Math.min(680, height - 32));
  if (workspace) await tabs.getByRole('tab', { name: 'AI 模型服务' }).click();
  await dialog.getByRole('button', { name: '刷新配置' }).waitFor();
  await dialog
    .getByRole('button', { name: '预览 config.json' })
    .waitFor({ state: workspace ? 'visible' : 'detached' });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
}

export async function checkDraft(dashboard, context) {
  await dashboard.emulateMedia({ reducedMotion: 'reduce' });
  await dashboard.getByText('填入示例原文', { exact: true }).click();
  for (const [width, height] of [
    [900, 600],
    [1024, 680],
  ]) {
    await dashboard.setViewportSize({ width, height });
    const project = dashboard.getByRole('button', { name: '打开本地项目' });
    const draft = dashboard.getByRole('button', { name: '带入工作台' });
    assert(await project.getAttribute('aria-keyshortcuts'));
    assert(await draft.isDisabled());
    const medium = await checkControl(project, 'md');
    await checkControl(draft, 'md');
    const small = await checkControl(
      dashboard.getByRole('button', { name: '添加资料' }),
      'sm',
    );
    const compact = await checkControl(
      dashboard.getByRole('button', { name: '软件采购开通' }),
      'xs',
    );
    await checkControl(
      dashboard.getByRole('button', { name: '打开设置' }),
      'sm',
      true,
    );
    console.log('Dashboard controls [height, font, radius]', width, {
      compact,
      small,
      medium,
    });
    await snapshot(dashboard, `home-${width}`);
    await checkSettings(dashboard, false, width, height);
  }
  // Keep the isolated dashboard alive for the template smoke below.
  const preference = { name: '打开工作台后关闭首页' };
  await dashboard.getByRole('button', { ...preference, pressed: true }).click();
  const keepOpen = dashboard.getByRole('button', {
    ...preference,
    pressed: false,
  });
  await keepOpen.waitFor();
  const open = dashboard.getByRole('button', { name: '带入工作台' });
  await open.waitFor();
  assert(await open.isDisabled());
  await dashboard.getByRole('button', { name: '软件采购开通' }).click();
  await checkControl(open, 'md');
  const original = await dashboard
    .getByRole('textbox', { name: '业务原文' })
    .inputValue();
  assert(original.length > 0);
  const [draft] = await Promise.all([
    context.waitForEvent('page'),
    open.click(),
  ]);
  await draft.locator('[data-workbench-trigger="project"]').click();
  await draft.getByRole('menuitem', { name: '保存到本地项目…' }).waitFor();
  await draft.keyboard.press('Escape');
  await draft.locator('[data-workbench-lens="business"]').waitFor();
  await checkEmptyBusinessRail(draft);
  await draft.waitForFunction(
    (text) => document.querySelector('[data-canvas-composer]')?.value === text,
    original,
  );
  await snapshot(draft, 'unsent-draft');
  await draft.close();
  await keepOpen.click();
  await dashboard
    .getByRole('button', { ...preference, pressed: true })
    .waitFor();
}

async function lensGeometry(review) {
  return review.locator('[data-story-scroll]').evaluate(async (scroller) => {
    await document.fonts.ready;
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    const rows = [...scroller.querySelectorAll('[data-story-step]')];
    const port = scroller.getBoundingClientRect();
    return {
      top: port.top,
      camera: document.querySelector('#workbench-canvas .react-flow__viewport')
        ?.style.transform,
      scroll: scroller.scrollTop,
      headings: rows.map((row) => {
        const heading = row.querySelector('[data-story-step-toggle]');
        return {
          step: row.dataset.storyStepKey,
          open: heading.ariaExpanded,
          top: heading.getBoundingClientRect().top - port.top,
        };
      }),
      active: scroller.querySelector('[aria-current="step"]')?.dataset
        .storyStep,
      field: scroller.querySelector(
        '[data-story-lens="business"] [data-story-field][aria-current="true"]',
      )?.dataset.storyField,
    };
  });
}

function assertLensGeometry(before, after, engineering, context) {
  const relative = ({ top: _portTop, headings, ...rest }) => ({
    ...rest,
    headings: headings.map(({ top, ...heading }, i) => ({
      ...heading,
      // The active receipt can have a taller business-only footer at narrow
      // widths. Every other spacing must match across the two lenses.
      gap:
        i > 0 && headings[i - 1].open === 'false'
          ? top - headings[i - 1].top
          : undefined,
    })),
  });
  // The business retelling controls and engineering header have different
  // heights. Retain scroll and selection across layouts, and demand exact
  // geometry when returning to the business layout.
  assert.deepEqual(
    engineering ? relative(after) : after,
    engineering ? relative(before) : before,
    JSON.stringify({ ...context, before, after }),
  );
}

// Switch from a persistent control rather than a tree, splitter, or transient menu.
export async function switchLensByShortcut(page) {
  await workbenchMenu(page).press('Shift+D');
}

async function checkStoryLenses(page, review, width) {
  const steps = review.locator('[data-story-step-toggle]');
  await steps.nth(6).waitFor();
  assert.equal(await steps.count(), 7);
  for (let i = 0; i < 7; i++) {
    const heading = steps.nth(i);
    if ((await heading.getAttribute('aria-expanded')) !== 'true')
      await heading.press('Enter');
    const receipt = review.locator(
      `[data-story-step="${i + 1}"][aria-current="step"] [data-story-lens="business"]:visible`,
    );
    await receipt.waitFor();
    if (i === 0) {
      const total = receipt.locator('[data-story-field="total_amount_minor"]');
      if (!(await total.isVisible()))
        await receipt.getByRole('button', { name: '展开核对' }).click();
      if ((await total.getAttribute('aria-current')) !== 'true')
        await total
          .getByRole('button', { name: /45\.00/, pressed: false })
          .click();
      await total
        .getByRole('button', { name: /45\.00/, pressed: true })
        .waitFor();
    }
    const before = await lensGeometry(review);
    assert.equal(before.active, String(i + 1));
    assert.equal(before.headings[i].open, 'true');
    if (i === 0) assert.equal(before.field, 'total_amount_minor');
    for (const via of ['button', 'shortcut']) {
      for (const engineering of [true, false]) {
        if (via === 'button') {
          if (engineering) await enterEngineering(page);
          else await enterBusiness(page);
        } else await switchLensByShortcut(page);
        const activeLens = engineering ? 'engineering' : 'business';
        await page.locator(`[data-workbench-lens="${activeLens}"]`).waitFor();
        await review
          .locator(`[data-story-lens="${activeLens}"]:not([inert])`)
          .waitFor();
        assert.equal(
          await page.locator('[data-story-lens][inert] :focus').count(),
          0,
        );
        const after = await lensGeometry(review);
        assertLensGeometry(before, after, engineering, {
          width,
          i,
          via,
          activeLens,
        });
        if (engineering && i === 0 && via === 'button')
          await snapshot(page, `contract-${width}`);
      }
    }
  }
  await steps.first().press('Enter');
  console.log(
    'Seven story steps retained their headings, field and reading position',
    width,
  );
}

export async function resizeWorkbench(page, width, height) {
  await page.setViewportSize({ width, height });
  // Let ResizeObserver update both pane defaults before sampling the grid.
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
}

async function checkGlossaryGeometry(page, glossary, width, height) {
  const box = await glossary.boundingBox();
  assert(box);
  assert(Math.abs(box.width - Math.min(width * 0.94, 1120)) < 1);
  assert.equal(box.height, Math.min(height * 0.8, 720));
  assert(Math.abs(box.x - (width - box.width) / 2) < 1);
  assert(Math.abs(box.y - (height - box.height) / 2) < 1);
  const close = glossary.getByRole('button', { name: '关闭', exact: true });
  await close.click({ trial: true });
  assert(await glossary.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  const search = glossary.getByRole('searchbox', { name: '搜索词典' });
  const input = await search.boundingBox();
  assert(input && input.x >= box.x && input.y >= box.y);
  assert(input.x + input.width <= box.x + box.width + 1);
  return close;
}

function referenceColumns(width) {
  switch (width) {
    case 1180:
      return [220, 640, 320];
    case 1279:
      return [220, 739, 320];
    case 1280:
      return [220, 740, 320];
    case 1440:
      return [240, 840, 360];
    default:
      throw new Error(`Missing reference dimensions at ${width}px`);
  }
}

async function checkInitialReceipt(review) {
  const scroller = review.locator('[data-story-scroll]');
  const port = await scroller.boundingBox();
  const steps = scroller.locator('[data-story-step]');
  const first = await steps.first().boundingBox();
  const next = await steps.nth(1).boundingBox();
  const evidence = JSON.stringify({ port, first, next });
  assert(
    first.x >= port.x && first.x + first.width <= port.x + port.width,
    evidence,
  );
  assert(
    first.y >= port.y && first.y + first.height <= port.y + port.height,
    evidence,
  );
  assert.equal(next.y - (first.y + first.height), 12, evidence);
  assert(
    await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    evidence,
  );
  // The retelling toolbar uses part of the initial viewport. The next step
  // must still be keyboard-focusable and scroll fully into the reading area.
  const toggle = steps.nth(1).locator('[data-story-step-toggle]');
  const scroll = await scroller.evaluate((el) => el.scrollTop);
  await toggle.focus();
  await toggle.and(review.locator(':focus')).waitFor();
  const heading = await toggle.boundingBox();
  assert(
    heading.y >= port.y &&
      heading.y + heading.height <= port.y + port.height + 1,
  );
  assert((await scroller.evaluate((el) => el.scrollTop)) > scroll);
  await scroller.evaluate((el, offset) => {
    el.scrollTop = offset;
  }, scroll);
  const calculation = steps.first().locator('details').filter({
    hasText: '查看核算依据',
  });
  await calculation.getByText('查看核算依据', { exact: true }).waitFor();
  assert.match(await calculation.textContent(), /3 件.*¥15\.00.*¥45\.00/);
}

export async function checkDirectOrder(editor, context, temp) {
  await enterEngineering(editor);
  const sample = await copyFixture(temp, 'commodity-rfp');
  const modelFile = path.join(
    sample,
    '.evidence/model/entities/evidence-contract--commodity-order.json',
  );
  const order = JSON.parse(await readFile(modelFile, 'utf8'));
  const totalField = order.attributes.find(
    ({ name }) => name === 'total_amount_minor',
  );
  const longMeaning = [
    totalField.meaning,
    '直签示例：订单总价由订购数量乘每件单价得出。',
    '经报价签约示例：相同规则适用于不同合同实例，示例值可不同。',
    '接口示例：POST /commodity-orders/{contractId}/payment/confirmation',
    '业务说明：付款申请、支付回执与渠道流水分别提供不同依据。',
  ].join('\n');
  totalField.meaning = longMeaning;
  await writeFile(modelFile, JSON.stringify(order, null, 2) + '\n');
  const [page] = await Promise.all([
    context.waitForEvent('page'),
    editor.evaluate(
      (root) => window.evidenceAPI.projects.openEditorWindow(root),
      sample,
    ),
  ]);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await enterBusiness(page);
  const graphPane = page.locator('#workbench-canvas');
  await graphPane
    .and(page.locator('[data-state="closed"]'))
    .waitFor({ state: 'attached' });
  assert.equal((await graphPane.boundingBox()).width, 0);
  await (await workbenchAction(page, '展开伴随图')).click();
  const story = await directOrderGraph(page);
  const rail = page.getByRole('complementary', { name: '业务流' });
  const search = rail.getByRole('searchbox', {
    name: '搜索故事、角色、字段或金额',
  });
  const filters = rail.getByRole('button', { name: '筛选故事', exact: true });
  const unready = rail.getByRole('button', { name: '仅未就绪' });
  const type = rail.getByRole('combobox', { name: '流程类型' });
  await checkControl(search, 'md');
  assert.equal(await type.isVisible(), false);
  assert.equal(await unready.isVisible(), false);
  await filters.click();
  for (const filter of [type, unready])
    assert.equal((await filter.boundingBox()).height, 30);
  await checkControl(
    rail.getByRole('button', { name: '折叠全部' }),
    'xs',
    true,
  );
  await search.fill('no-matching-flow');
  await rail.getByText('没有匹配的业务流').waitFor();
  await search.fill('直接签约');
  await search.press('Tab');
  assert(await filters.evaluate((el) => el === document.activeElement));
  await filters.press('Tab');
  assert(await type.evaluate((el) => el === document.activeElement));
  await type.press('Tab');
  assert(await unready.evaluate((el) => el === document.activeElement));
  await unready.press('Space');
  await rail.getByRole('button', { name: '仅未就绪', pressed: true }).waitFor();
  await unready.press('Space');
  await rail
    .getByRole('button', { name: '仅未就绪', pressed: false })
    .waitFor();
  await type.press('Enter');
  await page.getByRole('listbox').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('listbox').waitFor({ state: 'hidden' });
  await rail.getByRole('button', { name: '清除筛选' }).click();
  assert.equal(await search.inputValue(), '');
  await expandNavigatorGroup(page, '履约故事');
  await story.click();
  const review = page.getByRole('region', { name: '业务故事', exact: true });
  await review.getByText('直接签约', { exact: true }).first().waitFor();
  const confirmations = rail.getByRole('region', {
    name: '待确认',
    exact: true,
  });
  const toggle = confirmations.getByRole('button', {
    name: '待确认 0',
    exact: true,
  });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true')
    await toggle.click();
  await confirmations.getByText('暂无待确认项').waitFor();
  await toggle.click();
  const openDelivery = () =>
    deliveryButton(page, '交付 · 模型检查通过').click();
  await checkControl(workbenchMenu(page), 'sm', true);
  await enterBusiness(page);
  await showStoryDetails(page);
  await review.getByRole('button', { name: '订单总价 ¥45.00' }).waitFor();
  await checkInitialReceipt(review);
  await checkStoryDisclosure(page, review);
  for (const [width, height] of [
    [1440, 900],
    [1180, 760],
    [390, 760],
  ]) {
    await resizeWorkbench(page, width, height);
    const operations = review.getByText('故事操作', { exact: true });
    const trigger = review.getByRole('button', {
      name: '故事工具',
      exact: true,
    });
    if (!(await trigger.isVisible())) await operations.click();
    await trigger.click();
    const menu = page.getByRole('menu');
    await menu.getByRole('menuitem', { name: '双例同屏对照' }).waitFor();
    assert.equal(await menu.getByRole('group').count(), 4);
    const bounds = await menu.boundingBox();
    assert(
      bounds.x >= 0 &&
        bounds.x + bounds.width <= width + 1 &&
        bounds.y + bounds.height <= height + 1,
      JSON.stringify(bounds),
    );
    await snapshot(page, 'tools-' + width);
    await menu.getByRole('menuitem', { name: '双例同屏对照' }).click();
    const comparison = page.getByRole('region', { name: '双例同屏对照' });
    const originalPrice = comparison.getByRole('button', {
      name: '直接签约 · 每件单价 · 查看字段',
    });
    await originalPrice.waitFor();
    const price = comparison.getByRole('button', {
      name: '经询价报价签约 · 每件单价 · 查看字段',
    });
    assert.match(await price.innerText(), /12\.50/);
    const first = await originalPrice.boundingBox();
    const second = await price.boundingBox();
    const alignment = JSON.stringify({ width, first, second });
    if (width >= 1180) {
      assert(
        first.y < second.y + second.height && second.y < first.y + first.height,
        alignment,
      );
      assert(first.x + first.width <= second.x, alignment);
    } else {
      assert(first.y + first.height <= second.y, alignment);
    }
    await snapshot(page, 'comparison-initial-' + width);
    assert(
      await comparison.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    await price.scrollIntoViewIfNeeded();
    await snapshot(page, 'comparison-' + width);
    await comparison.getByRole('button', { name: '返回全景履约故事' }).click();
    await operations.waitFor();
    await showStoryDetails(page);
  }
  for (const width of [1279, 1280, 1359, 1360, 1121, 920, 820, 768, 390, 320]) {
    await resizeWorkbench(page, width, 760);
    await checkStoryLenses(page, review, width);
  }
  const glossary = page.getByRole('dialog', { name: '业务概念词典' });
  for (const [width, height] of [
    [1180, 760],
    [1440, 900],
  ]) {
    await resizeWorkbench(page, width, height);
    const bounds = () =>
      Promise.all(
        ['#flow-navigator', '#workbench-story', '#workbench-canvas'].map((id) =>
          page.locator(id).boundingBox(),
        ),
      );
    const before = await bounds();
    assert.deepEqual(
      before.map((r) => r.width),
      referenceColumns(width),
    );
    const graph = page.locator('#workbench-canvas');
    await graph.getByRole('radio', { name: '当前步骤' }).click();
    const neighbor = graph.getByRole('button', { name: /^定位第 3 步/ });
    await neighbor.waitFor();
    const initial = await lensGeometry(review);
    const canvas = graph.locator('[data-region="canvas-viewport"]');
    const area = await canvas.boundingBox();
    const receipt = graph
      .locator('[data-node-id]')
      .filter({ hasText: '¥45.00' });
    for (const node of [receipt, neighbor]) {
      const rect = await node.boundingBox();
      assert(
        rect.x >= area.x &&
          rect.y >= area.y &&
          rect.x + rect.width <= area.x + area.width &&
          rect.y + rect.height <= area.y + area.height,
        JSON.stringify({ width, area, rect }),
      );
    }
    const camera = () =>
      canvas
        .locator('.react-flow__viewport')
        .evaluate((el) => el.style.transform);
    const initialCamera = await camera();
    await snapshot(page, `direct-${width}`);
    await enterEngineering(page);
    await review
      .locator('[data-story-lens="engineering"]:not([inert])')
      .waitFor();
    assertLensGeometry(initial, await lensGeometry(review), true, { width });
    assert.equal(await camera(), initialCamera);
    await snapshot(page, `engineering-${width}`);
    await enterBusiness(page);
    await review.locator('[data-story-lens="business"]:not([inert])').waitFor();
    assert.deepEqual(await lensGeometry(review), initial);
    assert.equal(await camera(), initialCamera);
    await checkStoryLenses(page, review, width);
    assert.deepEqual(await bounds(), before);

    const trigger = graph.getByRole('button', {
      name: '概念词典',
      exact: true,
    });
    await trigger.click();
    await glossary.waitFor();
    const close = await checkGlossaryGeometry(page, glossary, width, height);
    const index = glossary.locator(
      '[data-glossary-index] [data-radix-scroll-area-viewport]',
    );
    const reader = glossary.locator(
      '[data-glossary-reader] [data-radix-scroll-area-viewport]',
    );
    const searchTerm = glossary.getByRole('searchbox', { name: '搜索词典' });
    await searchTerm.fill('total_amount_minor');
    await searchTerm.press('Enter');
    const heading = glossary.getByRole('heading', {
      name: '订单总价',
      exact: true,
    });
    await heading.and(glossary.locator(':focus')).waitFor();
    await glossary
      .getByRole('button', { name: '工程信息', pressed: false })
      .click();
    await reader
      .getByText('order.quantity * order.unit_price_minor', { exact: true })
      .waitFor();
    await reader
      .getByRole('button', {
        name: '查看契约 · POST /commodity-orders',
        exact: true,
      })
      .waitFor();
    const [indexBox, readerBox] = await Promise.all([
      index.boundingBox(),
      reader.boundingBox(),
    ]);
    assert(
      indexBox && readerBox && indexBox.x + indexBox.width <= readerBox.x + 1,
    );
    assert.equal(indexBox.y, readerBox.y);
    await searchTerm.fill('');
    assert(
      await index.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        return el.scrollTop > 0;
      }),
    );
    const indexOffset = await index.evaluate((el) => el.scrollTop);
    const readerScroll = await reader.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return {
        vertical: el.scrollTop,
        horizontal: el.scrollWidth - el.clientWidth,
      };
    });
    assert(readerScroll.vertical > 0 && readerScroll.horizontal <= 1);
    assert.equal(await index.evaluate((el) => el.scrollTop), indexOffset);
    await close.click({ trial: true });
    await snapshot(page, `glossary-${width}`);
    await page.keyboard.press('Escape');
    await glossary.waitFor({ state: 'detached' });
    await trigger.and(graph.locator(':focus')).waitFor();
    assert.deepEqual(await bounds(), before);
  }
  await openDelivery();
  const sheet = page.getByRole('dialog', { name: '交付' });
  await sheet.waitFor();
  await sheet
    .getByRole('region', { name: '交付前检查' })
    .getByText('直接签约', { exact: true })
    .waitFor();
  const browser = sheet.getByRole('region', { name: '故事与接口' });
  await browser.getByRole('radio', { name: '按故事', checked: true }).waitFor();
  assert.equal(await browser.getByLabel('筛选故事').innerText(), '直接签约');
  await browser
    .getByText('订单总价 = 3 件 × ¥15.00 = ¥45.00', { exact: true })
    .waitFor();
  await snapshot(page, 'delivery-1440');
  await sheet
    .getByRole('button', { name: '交付前检查', expanded: true })
    .click();
  await sheet.getByRole('tab', { name: 'OpenAPI 3.1 契约' }).click();
  await browser.getByText('按接口', { exact: true }).click();
  await browser.getByRole('searchbox', { name: '搜索契约' }).fill('支付');
  await browser
    .getByRole('button', {
      name: 'POST /commodity-orders/{contractId}/payment/confirmation',
      exact: true,
    })
    .click();
  await browser
    .getByRole('region', { name: '调用实例' })
    .getByRole('button', {
      name: /^经询价报价签约 .*order-from-quotation#pay$/,
    })
    .click();
  await browser.getByLabel('HAL 响应体').filter({ hasText: '15000' }).waitFor();
  await snapshot(page, 'delivery-openapi-1440');
  await sheet.getByRole('tab', { name: '会话变更' }).click();
  await sheet.getByRole('region', { name: 'API 增量变更' }).waitFor();
  await snapshot(page, 'delivery-diff-1440');
  await sheet.getByRole('tab', { name: 'Bruno 黑盒验收' }).click();
  await sheet.getByRole('list', { name: '验收用例' }).waitFor();
  await snapshot(page, 'delivery-bruno-1440');
  assert.equal(
    await sheet
      .getByRole('combobox', { name: '验收流程', exact: true })
      .innerText(),
    '直接签约',
  );
  const generate = sheet.getByRole('button', { name: 'AI 生成验收场景' });
  assert(
    await generate.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      const hit = document.elementFromPoint(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
      );
      return button.contains(hit);
    }),
    'Bruno scenario action must be visible above the fold',
  );
  await sheet.getByText('流程与接口详情', { exact: true }).click();
  const routes = sheet.getByRole('tab', { name: '按接口浏览' });
  const focus = sheet.getByRole('button', { name: '定位到画布实体' });
  // The preflight panel can put the selected route below the fold. A
  // visible locator alone does not mean it appears in the viewport.
  await focus.scrollIntoViewIfNeeded();
  await checkControl(focus, 'xs');
  await snapshot(page, 'bruno-route');
  await sheet.getByRole('tab', { name: /^异常校验/ }).click();
  await focus.waitFor({ state: 'detached' });
  await sheet
    .getByRole('region', { name: '自动派生校验清单' })
    .scrollIntoViewIfNeeded();
  await snapshot(page, 'bruno-checks');
  await routes.click();
  await focus.click();
  await sheet.waitFor({ state: 'detached' });
  await openFulfillmentNavigation(page);
  await story.click();
  await enterEngineering(page);
  await review.getByRole('region', { name: '工程契约 X 光' }).first().waitFor();
  await review.getByRole('button', { name: '故事工具', exact: true }).click();
  await page.getByRole('menuitem', { name: '链式联调' }).click();
  const chain = page.getByRole('dialog', { name: '链式联调' });
  await chain.getByRole('tab', { name: '正向联调', selected: true }).waitFor();
  await chain.getByRole('button', { name: '关闭', exact: true }).click();
  await chain.waitFor({ state: 'detached' });
  await checkEngineeringJourney(page, review, rail, openDelivery);
  // A shorter viewport keeps the final row outside TanStack's overscan range.
  await resizeWorkbench(page, 1180, 650);
  await page.keyboard.press('ControlOrMeta+1');
  await glossary.getByRole('radio', { name: '列表', exact: true }).click();
  const viewport = glossary.locator('[data-glossary-list-scroll]');
  const table = glossary.getByRole('table', { name: '业务对象列表' });
  const lastIndex = await table.getAttribute('aria-rowcount');
  assert.equal(lastIndex, '24'); // Header plus the 23 exportable objects.
  const lastRow = table.locator(
    `[data-glossary-row][aria-rowindex="${lastIndex}"]`,
  );
  await lastRow.waitFor({ state: 'detached' });
  await viewport.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const rowId = await lastRow.getAttribute('data-glossary-row');
  assert(rowId && (await viewport.evaluate((el) => el.scrollTop > 0)));
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    glossary.getByRole('button', { name: '导出 CSV' }).click(),
  ]);
  const csv = await readFile(await download.path(), 'utf8');
  const rows = [...csv.matchAll(/\r\n"([a-f\d-]{36})",/g)].map(([, id]) => id);
  assert.equal(new Set(rows).size, 23);
  assert.equal(rows.at(-1), rowId);
  assert.equal(rows.length, 23);
  await lastRow.getByRole('button', { name: /^在画布定位 / }).click();
  const located = page.locator(
    `[data-node-id="${rowId}"][aria-pressed="true"]`,
  );
  await located.and(page.locator(':focus')).waitFor();
  await page.getByRole('button', { name: '返回概念词典' }).click();
  await lastRow.and(glossary.locator(':focus')).waitFor();
  assert.equal(await lastRow.getAttribute('data-glossary-row'), rowId);
  assert(
    await lastRow.evaluate((row) => {
      const bounds = row.getBoundingClientRect();
      const container = row
        .closest('[data-glossary-list-scroll]')
        .getBoundingClientRect();
      const header = row.closest('table').tHead.getBoundingClientRect();
      return (
        bounds.top >= Math.max(container.top, header.bottom) - 1 &&
        bounds.bottom <= container.bottom + 1
      );
    }),
  );
  await snapshot(page, 'glossary-list-restored');
  await page.keyboard.press('Escape');
  await glossary.waitFor({ state: 'detached' });
  await page.close();
}

async function checkChainSplit(page, chain) {
  const divider = chain.getByRole('separator', {
    name: '调整请求和响应面板高度',
  });
  const ratio = () => divider.getAttribute('aria-valuetext');
  const original = '请求 45%，响应 55%';
  await divider.dblclick();
  assert.equal(await ratio(), original);
  const before = await divider.boundingBox();
  await divider.press('ArrowDown');
  const after = await divider.boundingBox();
  assert(after.y > before.y);
  assert.notEqual(await ratio(), original);
  const x = after.x + after.width / 2;
  const y = after.y + after.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 32, { steps: 4 });
  await page.mouse.up();
  assert((await divider.boundingBox()).y < after.y);
  await divider.dblclick();
  assert.equal(await ratio(), original);
  // Exercise the fallback without accessing the host clipboard.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async () => {
          throw new Error('clipboard denied');
        },
      },
    });
  });
  try {
    await chain.getByRole('button', { name: '复制请求体' }).click();
    await page
      .getByText('未能写入剪贴板，可选中文本手动复制。', { exact: true })
      .waitFor();
  } finally {
    await page.evaluate(() => Reflect.deleteProperty(navigator, 'clipboard'));
  }
}

async function checkEngineeringJourney(page, review, rail, openDelivery) {
  await enterEngineering(page);
  const search = rail.getByRole('searchbox', {
    name: '搜索故事、角色、字段或金额',
  });
  await search.fill('total_amount_minor');
  await rail
    .getByRole('region', { name: '直接签约', exact: true })
    .getByRole('button', { name: /^订单总价 total_amount_minor/ })
    .click();
  await enterBusiness(page);
  await showStoryDetails(page);
  const total = review.locator(
    '[data-story-field="total_amount_minor"][aria-current="true"]',
  );
  await total.getByRole('button', { name: /45\.00/, pressed: true }).waitFor();
  await review.getByRole('button', { name: '追溯字段' }).click();
  const contract = review.getByRole('region', { name: '工程契约 X 光' });
  await contract
    .getByRole('row')
    .filter({ hasText: 'total_amount_minor' })
    .filter({ hasText: '4500' })
    .waitFor();
  assert.match(
    await contract
      .getByRole('textbox', { name: '订单总价的计算公式' })
      .textContent(),
    /order\.quantity \* order\.unit_price_minor/,
  );
  await contract.getByRole('button', { name: '请求与响应' }).click();
  const chain = page.getByRole('dialog', { name: '链式联调' });
  const example = chain.getByRole('region', { name: '请求与响应示例' });
  await example.getByText(/示例 · 未执行/).waitFor();
  const expected = { sku: 'cotton-01', quantity: 3, unit_price_minor: 1500 };
  assert.deepEqual(
    JSON.parse(
      await example.getByLabel('请求体 JSON', { exact: true }).textContent(),
    ),
    expected,
  );
  await example.getByRole('button', { name: '正向联调' }).click();
  // Never run a request until the UI confirms the bundled Stub is active.
  await chain
    .getByRole('button', { name: '配置联调环境：内置 Stub' })
    .waitFor();
  const body = chain.getByLabel('请求体 JSON', { exact: true });
  await body.waitFor();
  assert.deepEqual(JSON.parse(await body.textContent()), expected);
  await snapshot(page, 'debug-1440');
  await checkChainSplit(page, chain);
  await chain
    .getByRole('button', { name: /^(运行当前步骤|运行至此)$/ })
    .click();
  await chain.getByText(/^201 · /).waitFor();
  await chain.getByText('OpenAPI 3.1 · 通过', { exact: true }).waitFor();
  const response = chain.getByRole('tablist', { name: '响应' });
  const assertions = await response
    .getByRole('tab', { name: /断言与漂移/ })
    .innerText();
  assert.match(assertions, /([1-9]\d*)\/\1$/);
  await snapshot(page, 'debug-executed-1440');
  await response.getByRole('tab', { name: /捕获变量 \([1-9]\d*\)/ }).waitFor();
  await chain.getByRole('tab', { name: /负向用例/ }).click();
  await chain.getByRole('radio', { name: '仅失败' }).click();
  const emptyRun = chain.getByRole('button', { name: '运行筛选结果 (0)' });
  await emptyRun.waitFor();
  assert.equal(await emptyRun.isDisabled(), true);
  await chain.getByRole('radio', { name: '自动派生' }).click();
  await chain
    .getByRole('button', { name: /^运行筛选结果 \([1-9]\d*\)$/ })
    .waitFor();
  const negative = chain
    .getByRole('listitem')
    .filter({ hasText: '提交只读字段「total_amount_minor」' });
  await negative.getByRole('button', { name: /^运行：/ }).click();
  const passed = negative.getByRole('button', { name: /自动派生 通过/ });
  await passed.waitFor();
  if ((await passed.getAttribute('aria-expanded')) !== 'true')
    await passed.click();
  await negative
    .getByRole('status')
    .filter({ hasText: /422 · .*模拟通过/ })
    .waitFor();
  const problem = JSON.parse(
    await negative.getByLabel('响应体 JSON', { exact: true }).textContent(),
  );
  assert.equal(problem.code, 'input.forbiddenField');
  assert.equal(problem.errors[0].pointer, '/total_amount_minor');
  await chain.getByRole('tab', { name: '正向联调' }).click();
  await response.getByRole('tab', { name: '步骤回执' }).click();
  const receipts = chain.getByRole('table', { name: '步骤回执' });
  await checkTouchTargets(
    page,
    chain.getByLabel('筛选步骤回执').locator('button'),
  );
  await receipts
    .getByRole('row')
    .filter({ hasText: 'POST /commodity-orders' })
    .filter({ hasText: '通过' })
    .filter({ hasText: '201' })
    .waitFor();
  await chain.getByRole('button', { name: '关闭', exact: true }).click();
  await chain.waitFor({ state: 'detached' });
  await openDelivery();
  const hub = page.getByRole('dialog', { name: '交付' });
  await hub.getByRole('region', { name: '交付前检查' }).waitFor();
  await hub.getByRole('tab', { name: 'Bruno 黑盒验收' }).click();
  const summary = hub.locator('summary').filter({ hasText: /Bruno 验收用例/ });
  if (!(await summary.evaluate((el) => el.closest('details').open)))
    await summary.click();
  await hub.getByRole('radio', { name: /^正向 ·/ }).click();
  await hub.getByRole('combobox', { name: '验收流程' }).click();
  await page.getByRole('option', { name: '直接签约', exact: true }).click();
  const order = hub
    .getByRole('list', { name: '验收用例' })
    .getByRole('button', { name: /商品订单合同/ })
    .first();
  await order.click();
  await hub.getByRole('button', { name: '打开联调', exact: true }).click();
  await chain.getByRole('tab', { name: '正向联调', selected: true }).waitFor();
  assert.match(
    await chain.getByRole('combobox', { name: '联调业务流' }).innerText(),
    /直接签约/,
  );
  assert.match(
    await chain.getByRole('combobox', { name: '联调步骤' }).innerText(),
    /商品订单合同/,
  );
  for (const [width, height] of [
    [1180, 760],
    [390, 760],
    [1440, 900],
  ]) {
    await resizeWorkbench(page, width, height);
    const bounds = await chain.boundingBox();
    assert(
      Math.abs(bounds.width - Math.min(width * 0.94, 760)) < 2,
      JSON.stringify(bounds),
    );
    for (const name of ['返回 Bruno 验收', '重置会话', '复制响应体']) {
      const action = chain.getByRole('button', { name, exact: true });
      await action.click({ trial: true });
      const button = await action.boundingBox();
      assert(
        button.x >= bounds.x && button.x + button.width <= width + 1,
        JSON.stringify({ name, button, width }),
      );
    }
    assert(
      await chain.evaluate(
        (drawer) => drawer.scrollWidth <= drawer.clientWidth + 1,
      ),
    );
    await snapshot(page, 'chain-return-' + width);
  }
  await chain.getByRole('button', { name: '返回 Bruno 验收' }).click();
  await hub
    .getByRole('tab', { name: 'Bruno 黑盒验收', selected: true })
    .waitFor();
  await page.keyboard.press('Escape');
  await hub.waitFor({ state: 'detached' });
  await contract
    .getByRole('button', { name: '在业务凭证查看 total_amount_minor' })
    .click();
  await total.getByRole('button', { name: /45\.00/, pressed: true }).waitFor();
  console.log(
    'Traced the order total through the contract, Stub 201 and 422, receipts and Bruno back to the same field',
  );
}

export async function openChainCommand(editor) {
  await editor.keyboard.press('ControlOrMeta+K');
  const commands = editor.getByRole('dialog', { name: '快速命令' });
  await commands.getByRole('combobox').fill('打开链式联调');
  await commands.getByRole('option', { name: /打开链式联调/ }).click();
  await commands.waitFor({ state: 'detached' });
}

export async function checkBreakpoints(editor) {
  await enterBusiness(editor);
  await editor.emulateMedia({ reducedMotion: 'reduce' });
  const graph = editor.locator('#workbench-canvas');
  if ((await graph.getAttribute('data-state')) === 'closed')
    await (await workbenchAction(editor, '展开伴随图')).click();
  const panes = ['#flow-navigator', '#workbench-story', '#workbench-canvas'];
  const bounds = () =>
    Promise.all(panes.map((id) => editor.locator(id).boundingBox()));
  const sheet = editor.locator('[data-workbench-delivery]');
  for (const [width, height] of [
    [1440, 900],
    [1180, 760],
    [1279, 760],
    [1280, 760],
  ]) {
    await resizeWorkbench(editor, width, height);
    const before = await bounds();
    assert.deepEqual(
      before.map((r) => r.width),
      referenceColumns(width),
    );
    for (const checked of [true, false]) {
      await switchLensByShortcut(editor);
      await editor
        .locator(
          `[data-workbench-lens="${checked ? 'engineering' : 'business'}"]`,
        )
        .waitFor();
      assert.deepEqual(await bounds(), before);
    }
    const trigger = deliveryButton(editor);
    await trigger.click();
    await sheet.waitFor();
    await sheet
      .getByRole('button', { name: '交付前检查', expanded: true })
      .waitFor();
    const box = await sheet.boundingBox();
    assert.equal(box.width, Math.min(width - 32, 1180));
    const selected = sheet
      .getByRole('tablist', { name: '交付视图' })
      .getByRole('tab', { selected: true });
    const artifact = await selected.innerText();
    await sheet
      .getByRole('tabpanel', { name: artifact, exact: true })
      .waitFor();
    assert.equal(box.x, (width - box.width) / 2);
    assert(
      Math.abs(box.y - (height - box.height) / 2) < 1,
      JSON.stringify(box),
    );
    await sheet.getByRole('tab', { name: 'OpenAPI 3.1 契约' }).click();
    await sheet.getByRole('region', { name: '故事与接口' }).waitFor();
    await sheet
      .getByRole('button', { name: '交付前检查', expanded: false })
      .waitFor();
    const detail = await sheet.boundingBox();
    assert.equal(detail.width, box.width);
    assert(detail.height <= height - 32);
    await editor.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
    await trigger.and(editor.locator(':focus')).waitFor();
    if (width === 1180 || width === 1440) {
      const glossary = editor.getByRole('dialog', { name: '业务概念词典' });
      const glossaryTrigger = editor.getByRole('button', {
        name: '概念词典',
        exact: true,
      });
      await glossaryTrigger.focus();
      await editor.keyboard.press('ControlOrMeta+1');
      await glossary.waitFor();
      await checkGlossaryGeometry(editor, glossary, width, height);
      await editor.keyboard.press('Escape');
      await glossary.waitFor({ state: 'detached' });
      await glossaryTrigger.and(editor.locator(':focus')).waitFor();
      await checkSettings(editor, true, width, height);
    }
  }
  const button = (name) => editor.getByRole('button', { name, exact: true });
  for (const width of [1179, 1121, 1024, 920, 820, 768, 390, 320]) {
    await resizeWorkbench(editor, width, 760);
    const trigger = workbenchMenu(editor);
    if (width < 920) {
      await (await workbenchAction(editor, '展开流程导航')).click();
      await button('关闭临时导航').waitFor();
      await editor.keyboard.press('Escape');
      await trigger.and(editor.locator(':focus')).waitFor();
    }
    await (await workbenchAction(editor, '展开伴随图')).click();
    await button('关闭临时伴随图').waitFor();
    await editor.keyboard.press('Escape');
    await trigger.and(editor.locator(':focus')).waitFor();
    const railWidth = width < 920 ? 0 : 220;
    assert.deepEqual(
      (await bounds()).map((box) => box.width),
      [railWidth, width - railWidth, 0],
    );
    const search = await button('打开快速命令').boundingBox();
    const more = await trigger.boundingBox();
    assert(
      search.x + search.width <= more.x,
      JSON.stringify({ width, search, more }),
    );
    const obscured = await editor
      .getByRole('banner', { name: '工作台顶栏' })
      .locator('button:visible')
      .evaluateAll((buttons) =>
        buttons
          .filter((button) => {
            const box = button.getBoundingClientRect();
            return !button.contains(
              document.elementFromPoint(
                box.x + box.width / 2,
                box.y + box.height / 2,
              ),
            );
          })
          .map((button) => button.getAttribute('aria-label') ?? button.title),
      );
    assert.deepEqual(obscured, [], 'Obscured header controls at ' + width);
    await snapshot(editor, `compact-${width}`);
  }
  await resizeWorkbench(editor, 1360, 760);
  await (await workbenchAction(editor, '收起流程导航')).waitFor();
  await editor.keyboard.press('Escape');
  await enterEngineering(editor);
  const chain = editor.locator('[data-workbench-chain-debug]');
  for (const width of [1360, 1359]) {
    await resizeWorkbench(editor, width, 760);
    await openChainCommand(editor);
    await chain.waitFor();
    const rect = await chain.boundingBox();
    assert.equal(rect.y, 56);
    assert.equal(rect.width, 760);
    const expectedRail = width === 1359 ? 0 : 227;
    await editor.waitForFunction(
      (w) =>
        document.querySelector('#flow-navigator').getBoundingClientRect()
          .width === w,
      expectedRail,
    );
    await editor.keyboard.press('Escape');
    await chain.waitFor({ state: 'detached' });
    assert.equal((await bounds())[0].width, expectedRail);
  }
  await (await workbenchAction(editor, '展开流程导航')).click();
  await (await workbenchAction(editor, '收起流程导航')).waitFor();
  await editor.keyboard.press('Escape');
}

export async function checkSourceStory(editor, context, temp) {
  const root = path.join(temp, 'video-vip-membership');
  const model = path.join(root, '.evidence/model');
  await cp(
    new URL(
      '../../../libs/evidence-model-core/tests/fixtures/regression/video-vip-membership/.evidence/',
      import.meta.url,
    ),
    path.join(root, '.evidence'),
    { recursive: true },
  );
  const original = await treeDigest(model);
  const [page] = await Promise.all([
    context.waitForEvent('page'),
    editor.evaluate(
      (directory) => window.evidenceAPI.projects.openEditorWindow(directory),
      root,
    ),
  ]);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await resizeWorkbench(page, 1440, 900);
  await enterBusiness(page);
  const rail = page.getByRole('navigation', { name: '业务故事' });
  const stories = rail.getByRole('region', { name: '业务故事导航' });
  const review = page.getByRole('region', { name: '业务故事', exact: true });
  for (const name of ['会员自动续期', '首期订购与权益开通']) {
    await stories.getByRole('button', { name, exact: true }).click();
    await review.getByRole('heading', { name, level: 1 }).waitFor();
  }
  assert.equal(await rail.getByRole('treeitem').count(), 0);
  assert.equal(await rail.getByRole('region', { name: '履约故事' }).count(), 0);
  await stories
    .getByRole('list', { name: '故事分幕' })
    .getByRole('button', { name: '01 会员首期充值和权益开通' })
    .waitFor();
  const closed = stories.locator('[data-motion-disclosure][data-state=closed]');
  const heights = await closed.evaluateAll((items) =>
    items.map((el) => el.getBoundingClientRect().height),
  );
  assert.deepEqual(
    heights,
    [0],
    'The inactive story takes no space below its heading',
  );
  const reading = review.getByRole('region', { name: '业务故事复述' });
  const charge = reading.getByRole('button', {
    name: /^会员服务商依《视频会员订阅协议》向个人会员发出《充值申请》，请付首期会员费30元/,
  });
  await charge.click();
  assert.equal(await charge.getAttribute('aria-current'), 'step');
  const fields = reading.getByRole('group', { name: '本步字段' });
  const selectedField = fields
    .locator('dl [data-story-field] button[aria-pressed]')
    .first();
  await selectedField.click();
  const selectedText = await selectedField.innerText();
  const selectedName = await selectedField.evaluate(
    (el) => el.closest('[data-story-field]').dataset.storyField,
  );
  const headings = () =>
    reading
      .locator('[data-story-step-toggle]')
      .evaluateAll((rows) =>
        rows.map((row) => row.getBoundingClientRect().top),
      );
  const basis = reading.getByRole('group', { name: '本句依据' });
  assert.equal(await basis.count(), 0);
  await reading.getByRole('button', { name: '查看依据' }).click();
  await basis.getByRole('button', { name: '充值申请', exact: true }).waitFor();
  await basis.getByText('会员服务商 · 发出', { exact: true }).waitFor();
  await basis.getByRole('button', { name: '会员权益开通回执' }).waitFor();
  assert.doesNotMatch(await reading.innerText(), /root#charge|POST \//);
  const screenshot = process.env.EVIDENCE_STORY_SCREENSHOT;
  if (screenshot) {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: screenshot, animations: 'disabled' });
  }

  const before = await headings();
  await enterEngineering(page);
  const fulfillments = await expandNavigatorGroup(page, '履约故事');
  await fulfillments
    .getByRole('button', { name: '会员首期充值和权益开通', exact: true })
    .waitFor();
  await reading
    .getByRole('button', {
      name: /发出《充值申请》.*履约 · 会员首期充值和权益开通.*POST \//,
    })
    .and(page.locator('[aria-current="step"]'))
    .waitFor();
  assert.deepEqual(await headings(), before);
  assert.equal(
    await reading
      .locator(
        '[data-story-lens=engineering] [data-story-field][aria-current=true]',
      )
      .first()
      .getAttribute('data-story-field'),
    selectedName,
  );
  await enterBusiness(page);
  assert.equal(await selectedField.innerText(), selectedText);
  assert.equal(await selectedField.getAttribute('aria-pressed'), 'true');
  await enterEngineering(page);
  await basis.getByText('root#charge', { exact: true }).waitFor();
  await basis.getByText('明确需求', { exact: true }).waitFor();
  const endpoint = 'POST /memberships/{contractId}/recharges';
  await basis.getByRole('button', { name: endpoint, exact: true }).click();
  const sheet = page.getByRole('dialog', { name: '交付' });
  await sheet
    .getByRole('tab', { name: 'OpenAPI 3.1 契约', selected: true })
    .waitFor();
  await sheet
    .getByRole('region', { name: '故事与接口' })
    .getByRole('button', {
      name: /发出.*POST \/memberships\/\{contractId\}\/recharges.*activation-core#charge/,
      pressed: true,
    })
    .waitFor();
  await sheet
    .getByRole('button', { name: '定位故事步骤', exact: true })
    .click();
  await sheet.waitFor({ state: 'detached' });
  await basis.getByText('root#charge', { exact: true }).waitFor();
  await reading
    .getByRole('button', {
      name: /^取得.*履约 · 会员首期充值和权益开通.*POST \//,
    })
    .click();
  await basis.getByText('root#debit-proof', { exact: true }).waitFor();
  await basis.getByRole('button', { name: /查看此步验收 · 预期/ }).click();
  await sheet
    .getByRole('list', { name: '验收用例' })
    .getByRole('button', { pressed: true, name: /first-auto-debit.*#paid/ })
    .waitFor();
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'detached' });
  await enterBusiness(page);
  await charge.waitFor();
  await Promise.all([
    page.waitForEvent('close'),
    page.close({ runBeforeUnload: true }),
  ]);
  assert.equal(await treeDigest(model), original);
  await editor.bringToFront();
  console.log(
    'Source business reading, sentence evidence and bound OpenAPI route passed',
  );
}

export async function checkQuestions(editor, context, temp, requests) {
  await enterBusiness(editor);
  const sample = await copyFixture(temp, 'commodity-rfp');
  const [page] = await Promise.all([
    context.waitForEvent('page'),
    editor.evaluate(
      (root) => window.evidenceAPI.projects.openEditorWindow(root),
      sample,
    ),
  ]);
  page.setDefaultTimeout(8000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await resizeWorkbench(page, 1440, 900);
  const story = await directOrderGraph(page);
  await story.click();
  await enterBusiness(page);
  await checkEmptyBusinessRail(page);
  const review = await showStoryDetails(page);
  await review.getByRole('button', { name: '订单总价 ¥45.00' }).waitFor();
  const composer = page.getByRole('region', { name: 'AI 指令', exact: true });
  const thread = page.getByRole('region', {
    name: '画布 AI 对话',
    exact: true,
  });
  const input = composer.getByPlaceholder('继续讲，或者告诉我哪里不对…');
  const send = composer.getByRole('button', { name: '发送', exact: true });
  await composer.getByRole('button', { name: '展开对话', exact: true }).click();
  await thread.waitFor();
  await composer
    .getByRole('radio', { name: '先讨论', checked: true })
    .waitFor();
  await composer.getByRole('radio', { name: '提出修改' }).waitFor();
  assert.equal(
    await page.getByPlaceholder('继续讲，或者告诉我哪里不对…').count(),
    1,
  );
  assert.equal(
    await page
      .getByRole('button', { name: /^(发送|提交问题|建模任务)$/ })
      .count(),
    1,
  );
  assert.equal(
    await page.getByRole('complementary', { name: '建模任务' }).count(),
    0,
  );
  // The asynchronous diagnostics add a wrapping action to the first receipt.
  await review
    .locator('[data-story-step="1"]')
    .getByRole('button', { name: /诊断建议/ })
    .waitFor();
  for (const width of [1440, 1180, 1279, 1280, 1359, 1360, 820, 390, 320]) {
    await resizeWorkbench(page, width, width === 1440 ? 900 : 760);
    // Wait for the expanded receipt to finish reflowing at this breakpoint, before typing.
    await review.locator('[data-story-step="1"]').evaluate(async (row) => {
      await document.fonts.ready;
      let height = row.getBoundingClientRect().height;
      for (let stable = 0; stable < 3; ) {
        await new Promise(requestAnimationFrame);
        const next = row.getBoundingClientRect().height;
        stable = next === height ? stable + 1 : 0;
        height = next;
      }
    });
    const before = await lensGeometry(review);
    const position = await input.boundingBox();
    assert(position && position.x >= 0 && position.x + position.width <= width);
    await input.fill('草稿');
    assert(await send.isEnabled());
    await send.click({ trial: true });
    assert.deepEqual(await lensGeometry(review), before);
    await input.clear();
    assert(await send.isDisabled());
    assert.deepEqual(await input.boundingBox(), position);
    await snapshot(page, 'questions-' + width);
  }
  await resizeWorkbench(page, 1440, 900);
  const before = await lensGeometry(review);
  const model = path.join(sample, '.evidence/model');
  const original = await treeDigest(model);
  const firstQuestion = '这些字段来自哪里？';
  const secondQuestion = '如果买 5 件，总价是多少？';
  const firstAnswer = thread.getByText(
    /签约凭证记录 3\[1\] 件.*核算总价.*45.00/,
  );
  const running = thread.getByRole('button', { name: '停止任务', exact: true });
  await input.fill(firstQuestion);
  assert.equal(requests.length, 0);
  await send.click();
  await firstAnswer.waitFor();
  await running.waitFor({ state: 'hidden' });
  const sources = thread.getByRole('region', { name: '来源', exact: true });
  await snapshot(page, 'chat-sources');
  await thread.getByRole('button', { name: /^全部来源/ }).click();
  const source = sources.getByRole('button', { name: /订单总价/ }).first();
  await source.waitFor();
  await sources.getByText('¥45.00', { exact: true }).waitFor();
  assert.deepEqual(await lensGeometry(review), before);
  await source.click();
  await review
    .locator(
      '[data-story-lens="business"] [data-story-field="total_amount_minor"][aria-current="true"]',
    )
    .waitFor();
  await thread.getByRole('button', { name: '返回原选区', exact: true }).click();
  await input.fill(secondQuestion);
  await send.click();
  await thread
    .getByText(/假设单价不变.*实际推演总价.*75.00.*正式签约数量还是 3\[1\] 件/)
    .waitFor();
  const rehearsal = thread.getByRole('region', {
    name: '演练结果',
    exact: true,
  });
  await rehearsal.getByText(/假设推演 · 不写回模型/).waitFor();
  await running.waitFor({ state: 'hidden' });
  await thread.getByText(firstQuestion, { exact: true }).waitFor();
  await firstAnswer.waitFor();
  await thread.getByText(secondQuestion, { exact: true }).waitFor();
  await page.waitForFunction(() => {
    const viewport = document.querySelector(
      '[data-slot="aui_thread-viewport"]',
    );
    const reply = viewport?.querySelector('[aria-label="演练结果"]');
    return (
      reply &&
      reply.getBoundingClientRect().top <
        viewport.getBoundingClientRect().bottom
    );
  });
  await rehearsal.getByText('查看推演', { exact: true }).click();
  await rehearsal.getByText('¥75.00', { exact: true }).waitFor();
  await snapshot(page, 'chat-what-if');

  await enterEngineering(page);
  await composer.getByRole('button', { name: '工具', exact: true }).click();
  assert(
    await page
      .getByRole('menuitem', { name: 'EML 工作稿', exact: true })
      .isDisabled(),
  );
  await page
    .getByRole('menuitem', { name: '回放当前选区', exact: true })
    .click();
  await rehearsal.getByText(/^模型回放通过 · [1-9]\d*\/[1-9]\d* 步$/).waitFor();
  await composer.getByRole('button', { name: '工具', exact: true }).click();
  await page.getByRole('menuitem', { name: '假设推演', exact: true }).click();
  const omit = thread.getByRole('region', { name: '假设推演', exact: true });
  assert.equal(await omit.getByRole('checkbox').count(), 1);
  await omit.getByRole('checkbox', { name: /^1\. 商品订单合同/ }).check();
  await omit.getByRole('button', { name: '进行假设推演' }).click();
  await rehearsal
    .last()
    .getByText(/假设推演 · 不写回模型 · 存在缺口/)
    .waitFor();
  await rehearsal
    .last()
    .getByRole('button', { name: '退出推演，查看正式模型' })
    .click();
  await rehearsal
    .last()
    .getByText(/^模型回放通过 · [1-9]\d*\/[1-9]\d* 步$/)
    .waitFor();
  assert.deepEqual(requests, [
    { hypothetical: false, readOnly: true, prior: false },
    { hypothetical: true, readOnly: true, prior: false },
  ]);
  assert.equal(await treeDigest(model), original);
  await thread.getByRole('button', { name: '收起对话', exact: true }).click();
  await thread.waitFor({ state: 'hidden' });
  await Promise.all([
    page.waitForEvent('close'),
    page.close({ runBeforeUnload: true }),
  ]);
  await editor.bringToFront();
  console.log(
    'Canvas AI conversation passed at nine widths: sourced follow-up, isolated recalculation and formal replay',
  );
}
