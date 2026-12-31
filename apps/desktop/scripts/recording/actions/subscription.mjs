import assert from 'node:assert/strict';
import { storyTitles } from '../runtime/desktop.mjs';
import { readAcceptancePlan } from '../runtime/workspace.mjs';
import { assertInterrupted, focusStep, selectStory } from './story.mjs';

// The desk abbreviates references to document names. Check the exact source
// steps separately, without presenting the exported plan as an HTTP result.
export function storyLinks({ data }, id, expected) {
  const flows = data.flows.filter((flow) => flow.id === id);
  assert.equal(flows.length, 1, id);
  const { steps } = flows[0];
  const links = {};
  for (const [ref, sources] of Object.entries(expected)) {
    const matches = steps.filter((step) => step.occurrenceId === ref);
    assert.equal(matches.length, 1, ref);
    const actual = matches[0].dependencies.filter(
      (source) => !source.endsWith('#discover'),
    );
    assert.deepEqual(actual.toSorted(), sources.toSorted(), ref);
    for (const source of sources)
      assert.ok(
        steps
          .slice(0, steps.indexOf(matches[0]))
          .some((step) => step.occurrenceId === source),
        source,
      );
    links[ref] = actual;
  }
  return { target: ['仅清单'], id, links };
}

export async function selectComposedStory(d, id, title, expected) {
  await d.check(title + ' · 验收清单依据', async () =>
    storyLinks(await readAcceptancePlan(d.workspace), id, expected),
  );
  await d.check(title, async () => {
    await selectStory(d, id, title);
    const progress = d.story.getByRole('group', {
      name: '流程分析',
      exact: true,
    });
    await progress.getByText(/^示例数据齐备/).waitFor();
    const status = await progress.innerText();
    assert.match(status, /示例数据齐备\s*([1-9]\d*)\/\1\s*步/);
    const count = await d.story.locator('[data-story-step]').count();
    await progress.getByText(`共 ${count} 步`, { exact: true }).waitFor();
    return { id, status };
  });
}

// The ten publication operations precede the ten payment and access operations.
export function assertLateConfirmation(d) {
  return assertInterrupted(d, [
    '第 13 步 · 代付委托书',
    '第 18 步 · 订阅款到账确认',
    '第 19 步 · 专栏开通申请',
    '第 20 步 · 阅读权限开通回执',
  ]);
}

// Inspect the active document, including collapsed calculated and referenced fields.
export async function documentStep(
  d,
  name,
  state,
  fields = {},
  { stepRef, role, position, pauses = {} } = {},
) {
  let receipt;
  await d.check(name, async () => {
    const scope = stepRef
      ? d.story.locator(`[data-story-step-key="${stepRef}"]`)
      : d.story;
    await focusStep({ page: d.page, story: scope }, name);
    const card = d.story.locator('[data-story-step][aria-current="step"]');
    const sheet = card.getByRole('article', { name: '业务单据' });
    const title = sheet.getByRole('heading', { level: 4 });
    const document = await title.innerText();
    assert.ok(document.startsWith(name.slice(name.indexOf('《'))), document);
    receipt = await sheet.getAttribute('data-story-receipt-key');
    assert.ok(receipt);
    assert.equal(
      receipt,
      stepRef ?? (await card.getAttribute('data-story-step-key')),
    );
    if (role)
      await sheet
        .getByText(role, { exact: true })
        .and(sheet.locator('dd'))
        .waitFor();
    if (position) {
      const [current, total] = position.split('/').map(Number);
      assert.equal(await card.getAttribute('data-story-step'), String(current));
      assert.equal(await d.story.locator('[data-story-step]').count(), total);
      const rows = storyTitles(d.page)
        .getByRole('list', { name: '故事步骤' })
        .getByRole('button');
      const row = rows.nth(current - 1);
      // The first receipt opens before the user has selected a navigator row.
      if (current === 1) await d.click(row);
      await row.and(d.page.locator('[aria-current="step"]')).waitFor();
    }
    await sheet.getByText(state, { exact: true }).waitFor();
    const expand = sheet.getByRole('button', { name: '展开核对', exact: true });
    if (await expand.isVisible()) await d.click(expand);
    const observed = {};
    for (const [label, expected] of Object.entries(fields)) {
      const field = sheet.getByRole('button', {
        name: label + ' ' + expected,
        exact: true,
      });
      await field.scrollIntoViewIfNeeded();
      observed[label] = await field
        .getByText(expected, { exact: true })
        .innerText();
      assert.equal(observed[label], expected);
      if (pauses[label]) {
        if (d.manifest.mode !== 'verify') await field.hover({ steps: 16 });
        await d.hold(pauses[label]);
      }
    }
    const warnings = await card
      .getByRole('list', { name: '本步交付诊断' })
      .getByRole('listitem')
      .allInnerTexts();
    if (!Object.keys(pauses).length)
      await d.hold(Object.keys(fields).length ? 2000 : 800);
    return { document, receipt, state, position, fields: observed, warnings };
  });
  return receipt;
}

// Only an exported negative case. No request to the subscription backend.
export function prepaidDeadline({ data }) {
  const matches = data.flows.filter(
    ({ derivation }) =>
      derivation?.sourceStepRef === 'subscribe-core#paid-1' &&
      derivation.rule === 'state.deadline_expired',
  );
  assert.equal(
    matches.length,
    1,
    'Expected a single exported late confirmation case',
  );
  const [{ id, derivation, steps }] = matches;
  assert.equal(derivation.sourceFlowId, 'journey-subscribe-prepaid');
  const reject = steps.at(-1);
  assert.equal(reject.occurrenceId, id + '#reject');
  assert.equal(reject.status, 409);
  assert.equal(reject.assertions['$.code'], 'state.conflict');
  assert.equal(reject.assertions['$.status'], 409);
  assert.ok(
    reject.dependencies.includes(
      'subscribe-core/@payment-proof-slot/prepaid-deduct#deducted-1',
    ),
  );
  return {
    target: ['仅清单'],
    id,
    ...derivation,
    expectedStatus: reject.status,
    expectedCode: reject.assertions['$.code'],
  };
}

export async function checkDeadlineExport(d) {
  await d.check('预付账户超时用例归属（未执行 HTTP）', async () =>
    prepaidDeadline(await readAcceptancePlan(d.workspace)),
  );
}
