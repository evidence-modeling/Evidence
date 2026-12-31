import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  initializeWorkspace,
  readModelDirectory,
  writeModelDirectory,
} from '@evidence/model-io';
import { evaluateScenario } from '@evidence/fulfillment';
import {
  applyStoryCatalog,
  authoredStories,
  resolveStoryTraces,
  resolveStoryFixtures,
  resolveComposition,
  type StoryScene,
} from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const cli = path.join(repo, 'apps/cli/dist/cli.js');
const fixture = (name: string) =>
  path.join(
    repo,
    `libs/evidence-model-core/tests/fixtures/acceptance/${name}/.evidence/model`,
  );
let root: string;
const model = () => path.join(root, '.evidence/model');
beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'evidence-story-e2e-')));
  const { document } = await readModelDirectory(fixture('procurement'));
  applyStoryCatalog(document, [
    ...authoredStories(document),
    {
      type: 'story',
      id: 'checkout',
      title: '采购结算',
      provenance: 'simulation',
      inputs: {},
      scenes: [
        {
          id: 'pay',
          title: '申请与确认',
          steps: [
            {
              kind: 'reference',
              id: 'root',
              storyRef: 'payment',
              bindings: {},
            },
          ],
        },
      ],
      composition: { rootStoryRef: 'payment' },
    },
  ]);
  await initializeWorkspace(root, document);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function invoke(args: string[]) {
  return new Promise<{ code: number; stdout: string; stderr: string }>(
    (resolve) => {
      const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' };
      delete env.FORCE_COLOR;
      execFile(
        process.execPath,
        [cli, 'story', ...args],
        { cwd: root, env, timeout: 15000 },
        (error, stdout, stderr) =>
          resolve({
            code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
            stdout,
            stderr,
          }),
      );
    },
  );
}

async function editModel(change: (document: DomainModelDocument) => void) {
  const { document } = await readModelDirectory(model());
  change(document);
  await writeModelDirectory(model(), document);
}
interface StoryOutput {
  id: string;
  type: string;
  replay: {
    steps: {
      ref: string;
      sourceStepId: string;
      receipt?: StoryScene;
      operation?: { action: string };
    }[];
  };
}
const stories = (content: string): StoryOutput[] => JSON.parse(content);

describe('built evidence story binary', () => {
  it('projects business facts deterministically without AI or source writes', async () => {
    const narration = '买卖双方签订采购协议，该单据作为申请付款的依据。';
    await editModel((document) => {
      const sources = authoredStories(document);
      const signed = sources.find((s) => s.id === 'payment')!.scenes[0]!
        .steps[0]!;
      if (signed.kind !== 'operation' || signed.operation.action !== 'create')
        throw new Error('Missing payment signing operation');
      Object.assign(signed, { narration });
      applyStoryCatalog(document, sources);
    });
    const args = ['--format', 'json'];
    const result = await invoke(args);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toBe('');
    const projections = stories(result.stdout);
    expect(projections.map(({ id }) => id)).toEqual(
      authoredStories((await readModelDirectory(model())).document).map(
        ({ id }) => id,
      ),
    );
    const checkout = projections.find((s) => s.id === 'checkout');
    expect(checkout?.type).toBe('story');
    const scenes = checkout!.replay.steps.map((step) => step.receipt!);
    expect(scenes[0]?.narrative).toMatchObject({
      prose: narration,
      status: 'recorded',
    });
    expect(scenes[1]?.narrative.status).toBe('baseline');
    expect(scenes.map((scene) => scene.stepIndex)).toEqual([1, 2, 3]);
    expect(
      scenes.map((scene) => scene.activity.workObject.entityLabel),
    ).toEqual(['采购协议', '货款支付申请', '货款支付确认']);
    expect(scenes[2]?.documentCard.systemFields).toMatchObject([
      {
        name: 'total_amount',
        label: 'total_amount',
        value: '500',
        rawValue: 500,
        origin: 'derived',
        emphasis: 'number',
        explanation: '按「Total amount」自动核算',
        derivation: {
          operands: [
            {
              label: 'quantity',
              value: '10',
              source: { receiptRef: 'root#requested' },
            },
            {
              label: 'unit_price',
              value: '50',
              source: { receiptRef: 'root#requested' },
            },
          ],
        },
        trail: [
          { fieldName: 'quantity', stepIndex: 2 },
          { fieldName: 'unit_price', stepIndex: 2 },
        ],
      },
    ]);
    expect(scenes[2]?.prerequisites).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          previousStepIndex: 2,
          workObjectLabel: '货款支付申请',
        }),
      ]),
    );
    expect(scenes[1]?.activity.fulfillment?.phase).toBe('request');
    expect(scenes[1]?.expectation).toMatchObject({
      expectedWorkObject: '货款支付确认',
      isControlGap: false,
    });
    expect((await invoke(args)).stdout).toBe(result.stdout);
    expect(readdirSync(root)).toEqual(['.evidence']);
    expect(result.stdout).not.toContain('\u001b');
  });

  it('exports each auto-debit confirmation with both requests in its period', async () => {
    const args = [
      '--workspace',
      path.join(
        repo,
        'libs/evidence-model-core/tests/fixtures/regression/video-vip-membership',
      ),
      '--flow',
      'renew-membership',
    ];
    const result = await invoke([...args, '--format', 'json']);
    expect(result.code, result.stderr).toBe(0);
    const [renewal] = stories(result.stdout);
    const scenes = renewal!.replay.steps.flatMap((step) => step.receipt ?? []);
    expect(scenes.some(({ storyId }) => storyId === 'activation-core')).toBe(
      true,
    );
    expect(scenes.some(({ stepId }) => stepId === 'paid')).toBe(true);
    expect(
      scenes.find(({ stepId }) => stepId === 'next-charge')?.stepIndex,
    ).toBeGreaterThan(1);
    for (const [payment, recharge, debit] of [
      ['next-paid', 'next-charge', 'next-debit'],
    ]) {
      const activity = scenes.find(
        (scene) => scene.stepId === payment,
      )!.activity;
      expect(activity.workObject.playedRoles.map((r) => r.roleLabel)).toEqual([
        '充值确认',
      ]);
      expect(
        activity.fulfillment?.requests.map((r) => [
          r.stepIndex,
          r.viaRole?.roleLabel,
        ]),
      ).toEqual([
        [
          scenes.find((scene) => scene.stepId === recharge)!.stepIndex,
          '充值确认',
        ],
        [scenes.find((scene) => scene.stepId === debit)!.stepIndex, undefined],
      ]);
    }
    const markdown = await invoke(args);
    expect(markdown.code, markdown.stderr).toBe(0);
    expect(markdown.stdout).toContain(
      '个人会员（订阅用户） → 会员服务商（视频服务商）',
    );
    expect(markdown.stdout).toContain('自动续费开通申请');
    expect(
      markdown.stdout.match(/单据：自动代扣确认（扮演：充值确认）/gu),
    ).toHaveLength(2);
    expect(markdown.stdout).toContain('第 1 幕');
    expect(markdown.stdout).not.toContain('关闭续费并处理冷静期退款');
  });

  it('exports all authored roots or a selected story with its operation bindings', async () => {
    const all = await invoke(['--export']);
    expect(all.code, all.stderr).toBe(0);
    const file = path.join(root, '.evidence/stories/story.md');
    const story = readFileSync(file, 'utf8');
    expect(story).toContain('采购结算');
    expect(story).toContain('POST /agreements');
    const selected = await invoke(['show', 'payment', '--export']);
    expect(selected.code, selected.stderr).toBe(0);
    expect(selected.stdout).toContain(file);
    const content = readFileSync(file, 'utf8');
    expect(content).toContain('POST /agreements');
    expect(content).not.toContain('采购结算');
  });

  it('defaults to Markdown', async () => {
    const fromTree = await invoke([]);
    expect(fromTree.code, fromTree.stderr).toBe(0);
    expect(fromTree.stdout).toMatch(/^# 故事\n/u);
    expect(fromTree.stdout).toContain('### 1.');
    expect(fromTree.stdout).toContain('承接第 2 步');
    expect(fromTree.stdout).toContain('total\\_amount：500');
    expect(fromTree.stdout).not.toContain(
      '186b3e07-8be8-5cea-ad93-f899c416d066#requested',
    );
    expect(fromTree.stdout).not.toContain('\u001b');
  });

  it.each([
    {
      workspace: 'home-renovation',
      flowId: 'custom-design-custom-design-bidding',
      firstStep: 'brief',
      registrations: [
        ['register-house', 'e0458137-66bc-5901-adc7-e5ac3b0d7013', 'house-18'],
      ],
    },
    {
      workspace: 'column-subscription',
      flowId: 'journey-subscribe-third-party',
      firstStep: 'subscribe-1',
      registrations: [
        [
          'register-publisher',
          'd1dfec0f-1d89-57cd-9799-61bd6e13c9e0',
          'publisher-main',
        ],
        [
          'register-column',
          '0e43e05e-5301-50e7-b5d0-71023d7ae18a',
          'column-system-design',
        ],
        [
          'register-chapter',
          '1cf8db91-ce91-5b3e-9972-f491fb8b9e31',
          'chapter-sd-01',
        ],
      ],
    },
  ])(
    'keeps $workspace registration in fixtures and starts its CLI story with evidence',
    async ({ workspace, flowId, firstStep, registrations }) => {
      const example = path.join(
        repo,
        workspace === 'home-renovation'
          ? 'libs/evidence-model-core/tests/fixtures/acceptance'
          : 'libs/evidence-model-core/tests/fixtures/regression',
        workspace,
      );
      const { document } = await readModelDirectory(
        path.join(example, '.evidence/model'),
      );
      const flow = resolveStoryTraces(document).find(
        (trace) => trace.flowId === flowId,
      );
      const preview = evaluateScenario(document, flowId);

      const result = await invoke([
        '--workspace',
        example,
        '--flow',
        flowId,
        '--format',
        'json',
      ]);
      expect(result.code, result.stderr).toBe(0);
      const [story] = stories(result.stdout);
      const issues = story!.replay.steps.filter(
        (step) => step.operation?.action === 'create' && step.receipt,
      );
      expect(issues.map(({ sourceStepId }) => sourceStepId)).toEqual(
        flow?.steps.map(({ stepId }) => stepId),
      );
      expect(preview.map(({ ref }) => ref)).toEqual(
        flow?.steps.map(({ ref }) => ref),
      );

      expect(flow?.steps[0]).toMatchObject({ stepId: firstStep, sequence: 1 });
      const fixtures = flow?.composed
        ? resolveComposition(document, flowId).fixtures
        : resolveStoryFixtures(document, flowId);
      expect(
        fixtures.map(({ id, workObjectRef, values }) => [
          id,
          workObjectRef,
          values.id,
        ]),
      ).toEqual(registrations);
      for (const [fixtureId] of registrations) {
        expect(flow?.steps.some(({ stepId }) => stepId === fixtureId)).toBe(
          false,
        );
        expect(
          issues.some(({ sourceStepId }) => sourceStepId === fixtureId),
        ).toBe(false);
      }
    },
  );

  it('projects procurement with business labels and links to exact system operations', async () => {
    const workspace = path.join(
      repo,
      'libs/evidence-model-core/tests/fixtures/models/multi-context-procurement',
    );
    const args = ['--workspace', workspace, '--format', 'markdown'];
    const happyPath = await invoke([...args, '--flow', 'happy-path']);
    expect(happyPath.code, happyPath.stderr).toBe(0);
    expect(happyPath.stdout).toContain(
      '卖方就「支付首期生产预付款」发起《首期生产预付款支付请求',
    );
    expect(happyPath.stdout).toContain(
      '买方就「支付首期生产预付款」出具《首期预付款到账回执登记',
    );
    expect(happyPath.stdout).toContain('openapi.json#/paths/');
    const engineering = await invoke([
      ...args,
      '--flow',
      'late-delivery-ctx-main-procurement',
    ]);
    expect(engineering.code, engineering.stderr).toBe(0);
    expect(engineering.stdout).toContain('分支起点：`happy-path#step-7`');
    expect(engineering.stdout).toContain('openapi.json#/paths/');
  });

  it('filters exact flow IDs without losing steps and rejects an absent flow', async () => {
    await writeModelDirectory(
      model(),
      (await readModelDirectory(fixture('procurement-deposit'))).document,
    );
    const all = await invoke(['--format', 'json']);
    expect(all.code, all.stderr).toBe(0);
    expect(stories(all.stdout).map((story) => story.id)).toEqual(
      expect.arrayContaining(['deposit', 'payment']),
    );
    for (const flow of ['payment', 'deposit']) {
      const selected = await invoke(['--format', 'json', '--flow', flow]);
      expect(selected.code, selected.stderr).toBe(0);
      expect(stories(selected.stdout)).toEqual(
        stories(all.stdout).filter((story) => story.id === flow),
      );
    }
    const absent = await invoke(['--flow', 'pay', '--export']);
    expect(absent.code).toBe(1);
    expect(absent.stdout).toBe('');
    expect(absent.stderr).toContain("未找到 ID 为 'pay' 的故事");
    expect(readdirSync(root)).toEqual(['.evidence']);
  });

  it.each(['markdown', 'json', 'text'])(
    'exports %s into newly created parent directories',
    async (format) => {
      const out = `.evidence/stories/story.${format === 'markdown' ? 'md' : format === 'text' ? 'txt' : 'json'}`;
      const args = ['--format', format];
      const direct = await invoke(args);
      const exported = await invoke([...args, '--export']);
      expect(direct.code, direct.stderr).toBe(0);
      expect(exported.code, exported.stderr).toBe(0);
      expect(exported.stdout.trim()).toBe(
        `故事已成功导出至: ${path.join(root, out)}`,
      );
      expect(exported.stderr).toBe('');
      const content = readFileSync(path.join(root, out), 'utf8');
      expect(content).toBe(direct.stdout);
      expect(content).not.toContain('\u001b');
      if (format === 'json') expect(stories(content)[0]?.id).toBe('checkout');
      if (format === 'markdown')
        expect(content).toContain('单据：货款支付申请');
      if (format === 'text') expect(content).toContain('单据：货款支付申请');
    },
  );

  it('compacts JSON without losing projection data and compacts text without losing document fields', async () => {
    const pretty = await invoke(['--format', 'json']);
    const compact = await invoke(['--format', 'json', '--compact']);
    expect(compact.code, compact.stderr).toBe(0);
    expect(compact.stdout.trim().split('\n')).toHaveLength(1);
    expect(stories(compact.stdout)).toEqual(stories(pretty.stdout));
    const fullText = await invoke(['--format', 'text']);
    const shortText = await invoke(['--format', 'text', '--compact']);
    expect(fullText.code, fullText.stderr).toBe(0);
    expect(shortText.code, shortText.stderr).toBe(0);
    expect(shortText.stdout).toContain('total_amount：500');
    expect(shortText.stdout).toContain('承接第 2 步');
    expect(shortText.stdout).toContain('协同待办');
    expect(shortText.stdout).not.toContain(
      '186b3e07-8be8-5cea-ad93-f899c416d066#requested',
    );
    expect(shortText.stdout.length).toBeLessThan(fullText.stdout.length);
    expect(shortText.stdout).not.toContain('┌');
    expect(fullText.stdout).not.toContain('\u001b');
  });

  it('never invents structural business stories for an empty source set', async () => {
    await editModel((document) => {
      applyStoryCatalog(document, []);
    });
    const result = await invoke(['--format', 'json', '--export']);
    expect(result.code, result.stderr).toBe(0);
    expect(
      stories(
        readFileSync(path.join(root, '.evidence/stories/story.json'), 'utf8'),
      ),
    ).toEqual([]);
    const human = await invoke([]);
    expect(human.code, human.stderr).toBe(0);
    expect(human.stdout).toContain('尚无故事');
    const verification = await invoke(['verify', '--json']);
    expect(verification.code).toBe(1);
    expect(stories(verification.stdout)).toEqual([]);
  });

  it('rejects invalid options or a missing workspace without creating exports', async () => {
    for (const args of [
      ['--workspace', 'missing'],
      ['--format', 'yaml'],
      ['--flow'],
      ['--format', 'json', '--format', 'text'],
    ]) {
      const result = await invoke([...args, '--export']);
      expect(result.code, args.join(' ')).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('Error:');
      expect(existsSync(path.join(root, '.evidence/stories'))).toBe(false);
    }
  });

  it.each([
    { kind: 'invalid JSON', content: '{' },
    { kind: 'invalid schema', content: '{}' },
  ])(
    'rejects a model manifest with $kind without creating exports',
    async ({ content }) => {
      writeFileSync(path.join(model(), 'model.json'), content);
      const result = await invoke(['--export']);
      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('model.json');
      expect(existsSync(path.join(root, '.evidence/stories'))).toBe(false);
    },
  );

  it('rejects a story step depending on a later step before export', async () => {
    // The model writer rejects forward references itself. Exercise the CLI on a hand-edited file.
    const file = path.join(model(), 'stories/story--payment.json');
    const source = JSON.parse(readFileSync(file, 'utf8'));
    expect(source.scenes[0].steps[0].id).toBe('signed');
    source.scenes[0].steps[0].basedOn = ['confirmed'];
    writeFileSync(file, JSON.stringify(source));
    const result = await invoke(['--format', 'json', '--export']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      'confirmed must reference an input or an earlier single-instance output',
    );
    expect(existsSync(path.join(root, '.evidence/stories'))).toBe(false);
    expect(result.stdout).toBe('');
    expect(readdirSync(root)).toEqual(['.evidence']);
  });

  it('reports export write failures with exit 1 and no success message', async () => {
    mkdirSync(path.join(root, '.evidence/stories/story.md'), {
      recursive: true,
    });
    const result = await invoke(['--export']);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Error:');
  });
});
