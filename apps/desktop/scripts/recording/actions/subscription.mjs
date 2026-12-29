import assert from 'node:assert/strict';
import { enterBusiness, enterEngineering } from '../runtime/desktop.mjs';
import { readAcceptancePlan } from '../runtime/workspace.mjs';
import { focusStep, waitForStory } from './story.mjs';

// The desk abbreviates references to document names. Check the exact source
// steps separately, without presenting the exported plan as an HTTP result.
export function journeyLinks({ data }, id, expected) {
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

export async function selectJourney(d, id, title, expected) {
  await d.check(title + ' · 验收清单依据', async () =>
    journeyLinks(await readAcceptancePlan(d.workspace), id, expected),
  );
  await d.check(title, async () => {
    await enterBusiness(d.page);
    const rail = d.page.getByRole('region', { name: '业务故事导航' });
    await d.click(rail.getByRole('button', { name: title, exact: true }));
    await d.story
      .getByRole('heading', { level: 1, name: title, exact: true })
      .waitFor();
    await d.story.getByRole('list', { name: '故事概览' }).waitFor();
    await d.click(
      d.story.getByRole('button', { name: '详细过程', exact: true }),
    );
    await enterEngineering(d.page);
    await waitForStory(d, id, title);
    try {
      const steps = d.story.locator('[data-story-step]');
      await steps.first().waitFor();
      const count = await steps.count();
      const progress = d.story
        .getByRole('group', { name: '流程分析', exact: true })
        .getByText(/^示例数据齐备/);
      await progress.getByText(count + '/' + count, { exact: true }).waitFor();
      return { id, status: await progress.innerText() };
    } finally {
      await enterBusiness(d.page);
    }
  });
}

// Inspect the active document, including collapsed calculated and referenced fields.
export async function documentStep(
  d,
  name,
  state,
  fields = {},
  { stepRef, heading, position, pauses = {} } = {},
) {
  let document;
  await d.check(name, async () => {
    const scope = stepRef
      ? d.story.locator(`[data-story-step-key="${stepRef}"]`)
      : d.story;
    await focusStep({ page: d.page, story: scope }, name);
    const card = d.story.locator('[aria-current="step"]').filter({
      has: d.page.getByRole('button', { name, exact: true, expanded: true }),
    });
    const sheet = card.getByRole('article', { name: '业务单据' });
    const title = sheet.getByRole('heading', { level: 4 });
    document = (await title.textContent()).replace(/^凭证示例/, '');
    assert.ok(document.startsWith(name.slice(name.indexOf('《'))), document);
    if (heading) assert.ok(document.includes(heading), document);
    if (position) {
      const [current, total] = position.split('/');
      await d.story
        .getByRole('group', { name: '故事演练' })
        .getByText(current.padStart(2, '0') + ' / ' + total.padStart(2, '0'), {
          exact: true,
        })
        .waitFor();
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
    return { document, state, position, fields: observed, warnings };
  });
  return document;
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
