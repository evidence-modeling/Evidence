import {
  mkdtempSync,
  realpathSync,
  mkdirSync,
  readFileSync,
  rmSync,
  existsSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyStoryCatalog, authoredStories } from '@evidence/model-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  initializeWorkspace,
  readModelDirectory,
  writeModelDirectory,
} from '@evidence/model-io';
import { dispatch } from '../router.js';

const fixtures = fileURLToPath(
  new URL(
    '../../../../libs/evidence-model-core/tests/fixtures/',
    import.meta.url,
  ),
);
let root: string;
let output: string[], errors: string[];
const context = () => ({
  cwd: root,
  stdout: (text: string) => output.push(text),
  stderr: (text: string) => errors.push(text),
  color: true,
});
beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'evidence-story-')));
  const { document } = await readModelDirectory(
    path.join(fixtures, 'acceptance/procurement/.evidence/model'),
  );
  applyStoryCatalog(document, [
    ...authoredStories(document),
    {
      type: 'story',
      id: 'checkout',
      title: '采购付款',
      inputs: {},
      provenance: 'record',
      scenes: [
        {
          id: 'decide',
          title: '选定供应商',
          steps: [
            { kind: 'narrative', id: 'intro', text: '双方商量采购条件。' },
          ],
        },
        {
          id: 'pay',
          title: '付款',
          steps: [
            { kind: 'narrative', id: 'agree', text: '采购员同意报价。' },
            {
              kind: 'reference',
              id: 'purchase',
              storyRef: 'payment',
              bindings: {},
            },
          ],
        },
      ],
    },
    {
      type: 'story',
      id: 'draft',
      title: '询价',
      inputs: {},
      provenance: 'record',
      scenes: [
        {
          id: 'ask',
          title: '商量',
          steps: [{ kind: 'narrative', id: 'ask', text: '先了解价格。' }],
        },
      ],
    },
  ]);
  await initializeWorkspace(root, document);
  output = [];
  errors = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function story(...args: string[]) {
  const status = await dispatch(['story', ...args], context());
  expect(status, errors.join('\n')).toBe(0);
  return output.pop()!;
}

describe('story command dispatch', () => {
  it('keeps authored sections, narrative-only drafts and instance replay distinct', async () => {
    const rows = JSON.parse(await story('list', '--json'));
    const [checkout, draft, payment, query] = [
      'checkout',
      'draft',
      'payment',
      'read.context-procurement-040ffd5925d4',
    ].map((id) => rows.find((s: { id: string }) => s.id === id));
    expect(query.scenes[0].steps[0].operation.action).toBe('read');
    expect(payment).toMatchObject({ id: 'payment', type: 'story' });
    expect(checkout).toMatchObject({
      id: 'checkout',
      type: 'story',
      scenes: [
        { id: 'decide' },
        {
          id: 'pay',
          steps: [
            { kind: 'narrative' },
            { kind: 'reference', storyRef: 'payment' },
          ],
        },
      ],
      draft: false,
      replay: {
        passed: true,
        steps: [
          { ref: 'purchase#signed' },
          { ref: 'purchase#requested' },
          { ref: 'purchase#confirmed' },
        ],
      },
    });
    expect(draft).toMatchObject({ id: 'draft', draft: true });
    expect(draft.replay).toMatchObject({
      status: 'narrative_only',
      passed: false,
      observation: 'simulation',
    });
    for (const format of ['markdown', 'text']) {
      const content = await story('--format', format);
      expect(content).toMatch(
        /第 1 幕 · 选定供应商[\s\S]*双方商量采购条件。[\s\S]*第 2 幕 · 付款[\s\S]*采购员同意报价。[\s\S]*货款支付申请/u,
      );
      expect(content).not.toContain('第 3 幕');
      expect(content).toContain('叙事草稿');
      expect(content).not.toMatch(/领域故事|履约故事/u);
      expect(content).toContain(query.title);
      expect(content).toContain('POST /agreements');
    }
    expect(await story('--flow', 'draft')).not.toMatch(
      /通过|已编译|purchase#/u,
    );
  });

  it('gates only on offline replay and never passes a narrative draft', async () => {
    const [payment] = JSON.parse(await story('verify', 'payment', '--json'));
    expect(payment.replay).toMatchObject({
      observation: 'simulation',
      status: 'passed',
      passed: true,
    });
    expect(payment.scenes[0].steps[0]).toMatchObject({
      kind: 'operation',
      operation: { action: 'create' },
    });
    expect(await story('verify', '--flow', 'checkout')).toContain(
      '模拟，未请求服务',
    );
    for (const selection of [['draft'], []]) {
      expect(
        await dispatch(['story', 'verify', ...selection, '--json'], context()),
      ).toBe(1);
      expect(JSON.parse(output.pop()!)).toContainEqual(
        expect.objectContaining({
          id: 'draft',
          replay: expect.objectContaining({
            status: 'narrative_only',
            passed: false,
          }),
        }),
      );
    }
  });

  it('keeps invocation overrides in the source but excludes generated roots from all actions', async () => {
    const model = path.join(root, '.evidence/model');
    const { document } = await readModelDirectory(model);
    const catalog = authoredStories(document);
    const reference = catalog.find((s) => s.id === 'checkout')!.scenes[1]!
      .steps[1]!;
    if (reference.kind !== 'reference')
      throw Error('Expected a payment reference');
    reference.overrides = { label: '预付款' };
    applyStoryCatalog(document, catalog);
    const helper = document.storyCatalog!.generated[0]!;
    await writeModelDirectory(model, document);
    const rows = JSON.parse(await story('list', '--json'));
    expect(rows.map(({ id }: { id: string }) => id).sort()).toEqual([
      'checkout',
      'draft',
      'payment',
      'read.context-procurement-040ffd5925d4',
    ]);
    expect(
      rows.find(({ id }: { id: string }) => id === 'checkout').scenes[1]
        .steps[1],
    ).toEqual(reference);
    for (const action of [
      ['show', helper],
      ['verify', helper],
      ['simulate', helper, '--step', `${helper}#signed`],
    ]) {
      expect(await dispatch(['story', ...action, '--json'], context())).toBe(1);
      expect(JSON.parse(output.pop()!)).toMatchObject({
        passed: false,
        error: expect.stringMatching(/未找到|FLOW_NOT_FOUND/u),
      });
    }
  });

  it('lists a missing-evidence hypothesis only for the selected issue and replays it in isolation', async () => {
    const args = [
      'simulate',
      '--flow',
      'checkout',
      '--step',
      'purchase#signed',
    ];
    const baseline = JSON.parse(await story(...args));
    expect(baseline.triggers).toMatchObject([
      { id: 'missing_evidence', stepRef: 'purchase#signed' },
    ]);
    const changed = JSON.parse(
      await story(...args, '--trigger', 'missing_evidence'),
    );
    expect(changed.evaluation).toMatchObject({
      passed: false,
      provenance: 'simulation',
    });
    expect(JSON.parse(await story(...args))).toEqual(baseline);
    expect(
      await dispatch(
        ['story', ...args.slice(0, -1), 'payment#signed'],
        context(),
      ),
    ).toBe(1);
    expect(errors.pop()).toContain('STEP_NOT_FOUND');
  });

  it('omits only the second invocation of a reused payment story', async () => {
    const model = path.join(root, '.evidence/model');
    const { document } = await readModelDirectory(model);
    const sources = authoredStories(document);
    const payment = sources.find((s) => s.id === 'payment')!;
    for (const step of payment.scenes[0]!.steps)
      if ('values' in step && step.values) delete step.values.id;
    sources.find((s) => s.id === 'checkout')!.scenes = [
      {
        id: 'pay',
        title: '两次付款',
        steps: ['first', 'second'].map((id) => ({
          kind: 'reference',
          id,
          storyRef: payment.id,
          bindings: {},
        })),
      },
    ];
    applyStoryCatalog(document, sources);
    await writeModelDirectory(model, document);
    const args = ['--flow', 'checkout', '--step', 'second#requested'];
    const { evaluation } = JSON.parse(
      await story('simulate', ...args, '--trigger', 'missing_evidence'),
    );
    expect(evaluation.results).toMatchObject([
      { sceneId: 'first', stepId: 'signed' },
      { sceneId: 'first', stepId: 'requested' },
      { sceneId: 'first', stepId: 'confirmed' },
      { sceneId: 'second', stepId: 'signed' },
    ]);
    const [report] = JSON.parse(
      await story('--flow', 'checkout', '--format', 'json'),
    );
    expect(report.replay.passed).toBe(true);
    expect(
      report.replay.steps.map(
        (step: { bindings: { use: { sceneId: string } }[] }) => [
          ...new Set(step.bindings.map(({ use }) => use.sceneId)),
        ],
      ),
    ).toEqual([
      ['first'],
      ['first'],
      ['first'],
      ['second'],
      ['second'],
      ['second'],
    ]);
    expect(report.replay.results.at(-1)).toMatchObject({
      sceneId: 'second',
      stepId: 'confirmed',
    });
    const bindings = await story('show', 'payment');
    expect(bindings).toContain('checkout/first#requested');
    expect(bindings).toContain('checkout/second#requested');
  });

  it('locates real graph calls, overrides and operation bindings in the same view', async () => {
    const workspace = [
      '--workspace',
      path.join(fixtures, 'regression/column-subscription'),
    ];
    const content = await story(
      ...workspace,
      '--flow',
      'journey-monthly-royalty',
    );
    expect(content).toContain('sub1#subscribe-1');
    expect(content).toContain('sub2#subscribe-1');
    const [domain] = JSON.parse(
      await story(
        ...workspace,
        '--format',
        'json',
        '--flow',
        'column-lifecycle',
      ),
    );
    expect(domain).toMatchObject({
      type: 'story',
      id: 'column-lifecycle',
    });
    expect(domain.replay.steps[0].bindings).toContainEqual(
      expect.objectContaining({
        method: 'POST',
        use: expect.objectContaining({
          origin: 'explicit',
          system: 'domain',
          stepId: 'publisher',
        }),
      }),
    );
    const [graph] = JSON.parse(
      await story(
        ...workspace,
        '--format',
        'json',
        '--flow',
        'journey-subscribe-prepaid',
      ),
    );
    const request = graph.replay.steps.find(
      (step: { entityKind: string }) =>
        step.entityKind === 'fulfillment_request',
    );
    const args = [...workspace, '--flow', graph.id, '--step', request.ref];
    const { triggers } = JSON.parse(await story('simulate', ...args));
    const result = JSON.parse(
      await story('simulate', ...args, '--trigger', triggers[0].id),
    );
    expect(result.evaluation.trigger.id).toBe(triggers[0].id);
  });

  it('rejects invalid options and missing roots before writing', async () => {
    for (const flags of [
      ['--format', 'yaml'],
      ['--flow', 'missing'],
      ['show'],
      ['show', 'checkout', '--flow', 'payment'],
      ['--system', '--flow', 'checkout'],
      ['--flow', 'checkout', '--flow', 'checkout'],
      ['--no-ai'],
    ])
      expect(await dispatch(['story', ...flags, '--export'], context())).toBe(
        1,
      );
    expect(
      await dispatch(['journey', 'run', '--flow', 'checkout'], context()),
    ).toBe(1);
    expect(errors.join('\n')).toContain('未找到');
    expect(output).toEqual([]);
    expect(existsSync(path.join(root, '.evidence/stories'))).toBe(false);
    const exported = path.join(root, '.evidence/stories/story.md');
    mkdirSync(path.dirname(exported));
    writeFileSync(exported, 'Previous story');
    writeFileSync(path.join(root, '.evidence/model/model.json'), '{');
    expect(await dispatch(['story', '--export'], context())).toBe(1);
    expect(readFileSync(exported, 'utf8')).toBe('Previous story');
  });

  it('documents offline actions without a separate orchestration command', async () => {
    const help = await story('--help');
    expect(help).toContain('Usage: evidence story');
    expect(help).toContain('--workspace');
    expect(help).toContain('default: markdown');
    expect(help).not.toContain('--system');
    expect(help).toContain('list | show | verify | simulate');
    expect(help).toContain('replay.steps[].ref');
    expect(help).not.toMatch(/journey/iu);
  });

  it('exports a single report with no terminal controls', async () => {
    await story('--format', 'text', '--export');
    const content = readFileSync(
      path.join(root, '.evidence/stories/story.txt'),
      'utf8',
    );
    expect(content).toContain('采购付款');
    expect(content).toContain('POST /agreements');
    expect(content).toContain('checkout/purchase#signed');
    expect(content).not.toContain('\u001b');
  });
});
