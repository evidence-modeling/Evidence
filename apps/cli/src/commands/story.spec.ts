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
import { applyStorySources, storySources } from '@evidence/model-core';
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
  const sources = storySources(document);
  sources.businessStories.push(
    {
      type: 'business_story',
      id: 'checkout',
      title: '采购付款',
      inputs: {},
      provenance: 'record',
      scenes: [
        {
          kind: 'narrative',
          id: 'intro',
          sectionId: 'decide',
          title: '选定供应商',
          text: '双方商量采购条件。',
        },
        {
          kind: 'narrative',
          id: 'agree',
          sectionId: 'pay',
          title: '付款',
          text: '采购员同意报价。',
        },
        {
          kind: 'fulfillment',
          id: 'purchase',
          sectionId: 'pay',
          title: '付款',
          storyRef: 'payment',
          bindings: {},
        },
      ],
    },
    {
      type: 'business_story',
      id: 'draft',
      title: '询价',
      inputs: {},
      provenance: 'record',
      scenes: [
        {
          kind: 'narrative',
          id: 'ask',
          sectionId: 'ask',
          title: '商量',
          text: '先了解价格。',
        },
      ],
    },
  );
  applyStorySources(document, sources);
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
    const [checkout, draft] = JSON.parse(await story('--format', 'json'));
    expect(checkout).toMatchObject({
      id: 'checkout',
      type: 'business_story',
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
    expect(draft).not.toHaveProperty('replay');
    for (const format of ['markdown', 'text']) {
      const content = await story('--format', format);
      expect(content).toMatch(
        /第 1 幕 · 选定供应商[\s\S]*双方商量采购条件。[\s\S]*第 2 幕 · 付款[\s\S]*采购员同意报价。[\s\S]*货款支付申请/u,
      );
      expect(content).not.toContain('第 3 幕');
      expect(content).toContain('叙事草稿');
      expect(content).not.toMatch(/POST |GET |履约故事|查阅payment/u);
    }
    expect(await story('--flow', 'draft')).not.toMatch(
      /通过|已编译|purchase#/u,
    );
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
    const sources = storySources(document);
    const payment = sources.fulfillmentStories.find((s) => s.id === 'payment')!;
    for (const step of payment.steps)
      if (step.operation === 'issue' && step.values) delete step.values.id;
    sources.businessStories[0]!.scenes = ['first', 'second'].map((id) => ({
      kind: 'fulfillment',
      id,
      sectionId: 'pay',
      title: '两次付款',
      storyRef: payment.id,
      bindings: {},
    }));
    applyStorySources(document, sources);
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
    expect(report.replay.results.at(-1)).toMatchObject({
      sceneId: 'second',
      stepId: 'confirmed',
    });
    const bindings = await story('--system', '--flow', 'payment');
    expect(bindings).toContain('checkout/first#requested');
    expect(bindings).toContain('checkout/second#requested');
  });

  it('locates real graph calls, overrides and domain operations without merging the views', async () => {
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
        '--system',
        '--format',
        'json',
        '--flow',
        'column-lifecycle',
      ),
    );
    expect(domain).toMatchObject({
      type: 'domain_story',
      id: 'column-lifecycle',
    });
    expect(domain.steps[0].bindings).toContainEqual(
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

  it('rejects invalid options and cross-view selection before writing', async () => {
    for (const flags of [
      ['--format', 'yaml'],
      ['--flow', 'payment'],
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

  it('documents both views without a separate orchestration command', async () => {
    const help = await story('--help');
    expect(help).toContain('Usage: evidence story');
    expect(help).toContain('--workspace');
    expect(help).toContain('default: markdown');
    expect(help).toContain('--system');
    expect(help).toContain('replay.steps[].ref');
    expect(help).not.toMatch(/journey/iu);
  });

  it('exports each view separately with no terminal controls', async () => {
    await story('--format', 'text', '--export');
    await story(
      '--system',
      '--flow',
      'payment',
      '--format',
      'text',
      '--export',
    );
    const content = readFileSync(
      path.join(root, '.evidence/stories/story.txt'),
      'utf8',
    );
    const system = readFileSync(
      path.join(root, '.evidence/stories/system.txt'),
      'utf8',
    );
    expect(content).toContain('采购付款');
    expect(system).toContain('POST /agreements');
    expect(system).toContain('checkout/purchase#signed');
    expect(content + system).not.toContain('\u001b');
  });
});
