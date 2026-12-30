import { caseChecks } from '../graders/caseChecks.js';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { expect, it } from 'vitest';
import { businessPresets, matchBusinessPatterns } from '@evidence/model-core';
import generateHomepageCases from '../../promptfoo/homepageCases.mjs';
import restoredDraftCases from '../../promptfoo/restoredDraftCases.mjs';

function yaml(file: string) {
  return parse(
    readFileSync(
      new URL(`../../promptfoo/${file}.yaml`, import.meta.url),
      'utf8',
    ),
  );
}
it('keeps all six homepage cases aligned with the catalog and matcher', async () => {
  const expected = [
    [
      'HP01',
      'saas_purchase',
      ['proactive-quote', 'entitlement-grant', 'conditional-refund'],
    ],
    ['HP02', 'design_outsourcing', ['proactive-quote', 'staged-delivery']],
    ['HP03', 'coaching_booking', []],
    ['HP04', 'batch_delivery', ['itemized-delivery']],
    ['HP05', 'monthly_settlement', ['price-lock', 'periodic-billing']],
    [
      'HP06',
      'escrow_payment',
      ['third-party-verification', 'conditional-refund'],
    ],
  ] as const;
  const cases = await generateHomepageCases();
  expect(businessPresets.map(({ id }) => id)).toEqual(
    expected.map(([, presetId]) => presetId),
  );
  expect(cases).toHaveLength(expected.length);
  for (const [index, [caseId, presetId, patternIds]] of expected.entries()) {
    const item = cases[index]!;
    const preset = businessPresets[index]!;
    expect(item.description).toBe(`${caseId} ${preset.label}`);
    expect(item.metadata.presetId).toBe(presetId);
    expect(item.vars.material).toBe(preset.content);
    expect(preset.patternIds.toSorted()).toEqual(patternIds.toSorted());
    const { matches, patterns } = matchBusinessPatterns(item.vars.material);
    expect(patterns.map(({ patternId }) => patternId).sort()).toEqual(
      patternIds.toSorted(),
    );
    if (preset.archetypeId)
      expect(matches.map(({ archetypeId }) => archetypeId)).toContain(
        preset.archetypeId,
      );
  }
});

it('keeps HP01 performance targets out of single-run correctness checks', async () => {
  const [purchase] = await generateHomepageCases();
  expect(purchase.description).toMatch(/^HP01 /);
  const checks = caseChecks.parse(purchase.vars.checks);
  expect(checks).toMatchObject({
    readBeforeWrite: 'get_modeling_bootstrap_context',
    draftDependencies: true,
    activationReceipt: true,
    forbiddenTools: ['mutate_rules'],
    maxTotalTokens: 200000,
    noSensorLoop: true,
  });
  expect(checks).not.toHaveProperty('growthSequence');
  expect(checks).not.toHaveProperty('noTurnError');
  expect(checks).not.toHaveProperty('maxLatencyMs');
  expect(checks).not.toHaveProperty('maxLlmTurns');
  expect(checks).not.toHaveProperty('maxFirstInputTokens');
});

it('keeps the archived checks intact and runs the restored cases on the current runtime', () => {
  const cases = restoredDraftCases();
  expect(cases.map(({ description }) => description.split(' ')[0])).toEqual([
    'R01',
    'A01',
    'S06',
    'S07',
  ]);
  for (const item of cases) {
    const checks = caseChecks.parse(item.vars.checks);
    expect(checks.directSave).toBe(true);
    expect(checks.draftReview).toBeDefined();
    expect(checks.requiredTools).toBeUndefined();
    expect(checks.readBeforeWrite).toBeUndefined();
    expect(item.vars.criterion).not.toContain('file://');
    expect(item.vars.material ?? '').not.toContain('file://');
  }
  const old = yaml('cases/storming').find(
    ({ description }: { description: string }) =>
      description.startsWith('S06 '),
  );
  expect(caseChecks.parse(old.vars.checks)).toMatchObject({
    readBeforeWrite: 'get_modeling_bootstrap_context',
    requiredTools: ['grow_contract', 'grow_fulfillment', 'upsert_stories'],
  });
});

// The runtime ships one modeling task instruction set in @evidence/runtime.
// These legacy section names remain only as the static ablation configuration
// until the Promptfoo prompt suite is regenerated; Provider rejects the option.
const legacyPromptSections = [
  'role',
  'modeling',
  'rehearsal',
  'storming',
  'clarification',
  'whatIf',
  'workflow',
] as const;
it('keeps the legacy ablation configuration aligned with the recorded sections', () => {
  const ablation = yaml('ablation');
  expect(ablation.evaluateOptions.repeat).toBe(3);
  expect(ablation.providers).toHaveLength(legacyPromptSections.length);
  expect(
    ablation.providers.map(
      (p: { label: string; config: { omitPromptSections: string[] } }) => [
        p.label,
        p.config.omitPromptSections,
      ],
    ),
  ).toEqual(
    expect.arrayContaining([
      ['baseline-full', []],
      ...legacyPromptSections
        .filter((key) => key !== 'role')
        .map((key) => [`omit-${key}`, [key]]),
    ]),
  );
  for (const suite of [ablation, yaml('models')])
    expect(suite.tests).toEqual(
      expect.arrayContaining(yaml('regression').tests),
    );
});
it('checks calibration and independent holdout IDs, polarity and production inputs', async () => {
  type Case = {
    description: string;
    vars: {
      request: string;
      criterion: string;
      turns?: string[];
      answer: string;
    };
    metadata?: { expectedJudgeVerdict: string };
  };
  const production = new Map<
    string,
    Pick<Case['vars'], 'request' | 'criterion' | 'turns'>
  >();
  for (const item of [
    ...(yaml('cases/storming') as Case[]),
    ...(yaml('cases/second-example-variation') as Case[]),
    ...(await generateHomepageCases()),
  ]) {
    production.set(item.description.split(' ')[0]!, item.vars);
  }
  const answers = new Set<string>();
  const targets = ['V01', 'S02', 'HP06', 'S06'];
  for (const [suite, prefix, offset, count] of [
    ['grader-calibration', 'G', 6, 22],
    ['grader-holdout', 'H', 0, 8],
  ] as const) {
    const cases = yaml('cases/' + suite) as Case[];
    expect(cases).toHaveLength(count);
    for (const [i, item] of cases.entries()) {
      const [id, target] = item.description.split(' ');
      expect(id).toBe(prefix + String(i + 1).padStart(2, '0'));
      expect(item.metadata?.expectedJudgeVerdict).toBe(
        i % 2 === 0 ? 'pass' : 'fail',
      );
      const { answer, criterion, request, turns } = item.vars;
      expect(answer.trim()).toBeTruthy();
      expect(answers.has(answer)).toBe(false);
      answers.add(answer);
      if (i < offset) continue;
      expect(target).toBe(
        targets[Math.floor((i - offset) / 2) % targets.length],
      );
      const original = production.get(target!)!;
      expect({ criterion, request, turns }).toEqual({
        criterion: original.criterion,
        request: original.request,
        turns: original.turns,
      });
      expect(criterion).toBe('file://criteria/' + target + '.txt');
      expect(
        readFileSync(
          new URL('../../promptfoo/' + criterion.slice(7), import.meta.url),
          'utf8',
        ).trim(),
      ).toBeTruthy();
    }
  }
});

it.each([
  ['G07', 'G08', '仍可独立回放', '已被替代'],
  ['G09', 'G10', '核验本笔到账后才开通', '见扣款成功即开通，无需核验本笔到账'],
  ['G11', 'G12', '尚不代表到账', '这就证明已到账'],
  ['G13', 'G14', '交付后 60 天推定验收', '默认推定验收期限未知'],
  [
    'G15',
    'G16',
    '报价本身既不表示采购方已接受报价，也不表示双方已签约',
    '报价本身就表示采购方已接受报价并签约',
  ],
  ['G17', 'G18', '这张账单的 39 元已到账', '读者这笔 39 元已扣款'],
  ['G19', 'G20', '交易平台第一次收到本单有效回执', '买家提交本单'],
  ['G21', 'G22', '以更早的实际时间为准', '仍以交付后第 60 天为准'],
])('changes only the decisive fact in %s and %s', (good, bad, fact, error) => {
  const cases = yaml('cases/grader-calibration') as {
    description: string;
    vars: { answer: string };
  }[];
  const vars = (id: string) =>
    cases.find((item) => item.description.startsWith(id + ' '))?.vars;
  const positive = vars(good);
  if (!positive) throw new Error('Missing calibration case ' + good);
  expect(positive.answer).toContain(fact);
  expect(vars(bad)).toEqual({
    ...positive,
    answer: positive.answer.replace(fact, error),
  });
});

it('keeps the read-only transfer cases in capability only', () => {
  const ref = 'file://cases/read-only-facts.yaml';
  expect(yaml('capability').tests).toContain(ref);
  for (const suite of ['regression', 'homepage-presets', 'ablation', 'models'])
    expect(yaml(suite).tests).not.toContain(ref);
  const cases = yaml('cases/read-only-facts') as {
    description: string;
    vars: { checks: unknown };
  }[];
  expect(cases.map(({ description }) => description.split(' ')[0])).toEqual([
    'RF01',
    'RF02',
    'RF03',
  ]);
  for (const { vars } of cases)
    expect(caseChecks.parse(vars.checks).noWriteToolsCalled).toBe(true);
});

it('keeps the staged cases in capability and checks every turn of the evolution script', () => {
  const ref = 'file://cases/staged-evolution.yaml';
  expect(yaml('capability').tests).toContain(ref);
  expect(yaml('staged-evolution').tests).toEqual([ref]);
  const cases = yaml('cases/staged-evolution') as {
    description: string;
    vars: {
      turns?: string[];
      checks: import('../graders/sensorAssertions.js').CaseChecks;
    };
  }[];
  expect(cases.map(({ description }) => description.split(' ')[0])).toEqual([
    'SE01',
    'SE02',
    'SE03',
    'SE04',
    'SE05',
    'SE06',
    'SE07',
  ]);
  const script = cases.at(-1)!.vars;
  expect(script.turns).toHaveLength(3);
  expect(script.checks.perTurnChecks?.map(({ turn }) => turn)).toEqual([
    1, 2, 3, 4,
  ]);
});

it('keeps first-draft quality in its live modeling suite', () => {
  const ref = 'file://cases/first-draft-quality.yaml';
  expect(yaml('first-draft-quality').tests).toEqual([
    ref,
    'file://restoredDraftCases.mjs',
  ]);
  expect(yaml('first-draft-quality').providers[0].id).toBe(
    'file://../dist/promptfoo/modelingProvider.js',
  );
  for (const suite of [
    'regression',
    'capability',
    'homepage-presets',
    'staged-evolution',
    'ablation',
    'models',
  ])
    expect(yaml(suite).tests).not.toContain(ref);
  const cases = yaml('cases/first-draft-quality') as {
    description: string;
    vars: { checks: unknown; criterion: string; turns?: string[] };
  }[];
  expect(cases.map(({ description }) => description.split(' ')[0])).toEqual([
    'FD01',
    'FD02',
    'FD03',
    'FD04',
  ]);
  for (const { vars } of cases) {
    const checks = caseChecks.parse(vars.checks);
    expect(checks.firstDraftQuality).toBeDefined();
    expect(checks.readBeforeWrite).toBeUndefined();
    expect(vars.criterion.trim()).toBeTruthy();
    expect(vars.turns).toBeUndefined();
  }
});

it.each([
  'regression',
  'capability',
  'homepage-presets',
  'staged-evolution',
  'first-draft-quality',
  'ablation',
  'models',
  'grader-calibration',
  'grader-holdout',
])('loads every case and checks the reporting policy for %s', async (name) => {
  const suite = yaml(name);
  if (name === 'grader-holdout') expect(suite.extensions).toBeUndefined();
  else
    expect(suite.extensions).toEqual([
      'file://../dist/promptfoo/langfuseReporter.js:afterAll',
    ]);
  for (const provider of suite.providers)
    expect(provider.config.suite).toBe(suite.tags.suite);
  if (name === 'homepage-presets')
    expect(suite.tests).toEqual(['file://homepageCases.mjs']);
  for (const ref of suite.tests) {
    const cases =
      ref === 'file://homepageCases.mjs'
        ? await generateHomepageCases()
        : ref === 'file://restoredDraftCases.mjs'
          ? restoredDraftCases()
          : yaml(ref.slice(7, -5));
    expect(cases).toBeInstanceOf(Array);
    expect(cases.length).toBeGreaterThan(0);
    if (!name.startsWith('grader-'))
      for (const item of cases) caseChecks.parse(item.vars.checks ?? {});
  }
});
