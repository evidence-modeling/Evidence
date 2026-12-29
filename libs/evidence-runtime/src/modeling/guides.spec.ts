import { compileSource } from '@evidence/compiler';
import { createModelSession } from '@evidence/model-session';
import {
  ModelingGuideTopicSchema,
  ModelingReadGuideResponseSchema,
} from '@evidence/protocol/modeling';
import { createEmptyDomainModel, digestCanonicalJson } from '@evidence/schema';
import { expect, it } from 'vitest';
import { References } from './inspect.js';
import { rehearse } from './rehearse.js';
import {
  GuidePages,
  MODELING_GUIDE_VERSION,
  modelingGuides,
} from './guides.js';

const model = createEmptyDomainModel();
const base = { revision: 0, digest: digestCanonicalJson(model) };
const scope = { contexts: 'all', createContexts: true } as const;
const guidePrograms = new Map(
  Object.entries(modelingGuides).map(([topic, guide]) => [
    topic,
    [
      ...(guide.eml ?? []),
      ...(guide.entries ?? []).flatMap(({ eml }) => eml ?? []),
    ],
  ]),
);

it.each(
  [...guidePrograms].flatMap(([topic, examples]) =>
    examples.map((example, index) => ({
      topic,
      ...example,
      index: index + 1,
    })),
  ),
)(
  'prepares or rejects the shipped $topic example $index without extra authority',
  ({ program, rejection }) => {
    const result = compileSource(program, { model, base, scope });
    if (rejection) {
      if (result.status === 'ready') throw Error('A counterexample compiled.');
      expect(result.status).toBe(rejection.status);
      const issues =
        result.status === 'invalid' ? result.diagnostics : result.questions;
      expect(issues).toContainEqual(
        expect.objectContaining({ code: rejection.code }),
      );
      return;
    }
    if (result.status !== 'ready') throw Error(JSON.stringify(result));
    const session = createModelSession({ document: model });
    const prepared = session.preparePlan(result.plan, scope);
    if (prepared.status !== 'prepared') throw Error(JSON.stringify(prepared));
    expect(session.getDocument()).toBe(model);
  },
);

it('recalculates the illustrated order when only the quantity changes', () => {
  const example = modelingGuides.money.eml?.[1];
  if (!example) throw Error('Missing order example.');
  const document = prepareExample(example.program);
  const story = document.stories[0]!;
  const sign = story.steps[0]!;
  const refs = new References();
  const ref = { kind: 'story' as const, id: refs.issue('story', story.id).id };
  const step = {
    kind: 'step' as const,
    id: refs.issue('step', `${story.id}#${sign.id}`).id,
  };
  const result = rehearse(
    document,
    {
      mode: 'what_if',
      ref,
      base: { revision: 1, digest: digestCanonicalJson(document) },
      changes: [{ kind: 'input', ref: step, field: 'quantity', value: 4 }],
    },
    refs,
  );
  expect(result).toMatchObject({
    status: 'ok',
    passed: true,
    data: {
      diff: expect.arrayContaining([
        expect.objectContaining({
          field: 'values.total',
          before: { currency: 'CNY', minorUnits: 4500 },
          after: { currency: 'CNY', minorUnits: 6000 },
        }),
      ]),
    },
  });
  expect(sign.values).toEqual({
    quantity: 3,
    unit_price: { currency: 'CNY', minorUnits: 1500 },
  });
  expect(sign.expect).toBeUndefined();
});

function prepareExample(program: string) {
  const compiled = compileSource(program, { model, base, scope });
  if (compiled.status !== 'ready') throw Error(JSON.stringify(compiled));
  const prepared = createModelSession({ document: model }).preparePlan(
    compiled.plan,
    scope,
  );
  if (prepared.status !== 'prepared') throw Error(JSON.stringify(prepared));
  return prepared.document;
}

it.each([
  {
    topic: 'journey',
    example: 1,
    title: '验证购课',
    kind: 'journey',
    count: 2,
  },
  {
    topic: 'breach',
    example: 0,
    title: '付款超期支线',
    kind: 'story',
    count: 3,
  },
] as const)(
  'rehearses the shipped $topic example with a derived request deadline',
  ({ topic, example, title, kind, count }) => {
    const program = modelingGuides[topic].eml?.[example]?.program;
    if (!program) throw Error(`Missing ${topic} guide example`);
    const document = prepareExample(program);
    const flow = (
      kind === 'journey' ? document.journeys : document.stories
    ).find((flow) => flow.title === title);
    if (!flow) throw Error(`Missing guide flow ${title}`);
    const refs = new References();
    const replay = rehearse(
      document,
      {
        mode: 'replay',
        base: { revision: 1, digest: digestCanonicalJson(document) },
        ref: { kind, id: refs.issue(kind, flow.id).id },
      },
      refs,
    );
    expect(replay).toMatchObject({
      status: 'ok',
      passed: true,
      compiledCount: count,
      totalCount: count,
      sources: expect.arrayContaining([
        expect.objectContaining({
          field: 'values.expired_at',
          provenance: 'simulation',
          value: expect.stringMatching(/^2026-08-11T01:01:00(?:\.000)?Z$/),
        }),
      ]),
    });
  },
);

it('rehearses the shipped end-to-end draft and rejects its recorded short return at the same guard', () => {
  const example = modelingGuides.patterns.entries?.find(({ title }) =>
    title.startsWith('首稿：'),
  )?.eml?.[0];
  if (!example)
    throw Error('The shipped guide must have a complete first draft.');
  const document = prepareExample(example.program);
  const [story] = document.stories;
  const rule = document.rules.find(
    (candidate) => candidate.counterexamples?.length,
  );
  const [counterexample] = rule?.counterexamples ?? [];
  if (!story || !rule || !counterexample?.inputs)
    throw Error('Incomplete guide example.');
  const target = { storyId: story.id, stepId: 'returned' };
  expect(
    createModelSession({ document }).validate().warnings ?? [],
  ).not.toContainEqual(
    expect.objectContaining({ path: 'stories[0].steps[0].values' }),
  );
  expect(story.provenance).toBe('simulation');
  expect(document.assumptions).toMatchObject([
    { status: 'ai_assumed', impact: 'high', targetRefs: [target] },
  ]);
  expect(document.disputes).toMatchObject([
    { status: 'pending_review', fieldTarget: { targetStepRef: target } },
  ]);
  expect(counterexample).toMatchObject({
    storyId: story.id,
    atStepId: target.stepId,
  });

  const refs = new References();
  const request = {
    base: { revision: 1, digest: digestCanonicalJson(document) },
    ref: { kind: 'story' as const, id: refs.issue('story', story.id).id },
  };
  const positive = rehearse(document, { ...request, mode: 'replay' }, refs);
  expect(positive).toMatchObject({
    status: 'ok',
    passed: true,
    compiledCount: 3,
    totalCount: 3,
  });
  if (
    positive.status !== 'ok' ||
    !('mode' in positive) ||
    positive.mode !== 'replay'
  )
    throw Error('No positive steps.');
  const deadline = positive.sources.find(
    (source) => source.field === 'values.expired_at',
  );
  expect(deadline?.provenance).toBe('simulation');
  expect(Date.parse(String(deadline?.value))).toBe(
    Date.parse('2026-08-12T09:10:00+08:00'),
  );
  const { kind, id } = positive.data.steps[2]!.ref;
  const [[field, value] = []] = Object.entries(counterexample.inputs);
  if (kind !== 'step' || !field || typeof value !== 'number')
    throw Error('Expected a change to the returned quantity.');
  const returned = { kind, id };
  const rejected = rehearse(
    document,
    {
      ...request,
      mode: 'what_if',
      changes: [{ kind: 'input', ref: returned, field, value }],
    },
    refs,
  );
  expect(rejected).toMatchObject({
    status: 'ok',
    passed: false,
    gaps: [
      expect.objectContaining({
        code: 'execution_failed',
        message: expect.stringContaining(rule.label),
        ref: returned,
      }),
    ],
  });
});

it('pages bundled guides in request order, serves runnable examples, and binds cursors to the read', () => {
  const guide = new GuidePages();
  const topics = [...ModelingGuideTopicSchema.options];
  const visited = [];
  let cursor: string | undefined;
  do {
    const response = ModelingReadGuideResponseSchema.parse(
      guide.read({ topics, cursor }, base, 'grant'),
    );
    if (response.status !== 'ok') throw Error(response.status);
    expect(response.data.version).toBe(MODELING_GUIDE_VERSION);
    expect(response.data.sections.length).toBeLessThanOrEqual(2);
    visited.push(
      ...response.data.sections.map(({ topic, examples, text }) => {
        expect(examples.length).toBeGreaterThan(0);
        expect(text).toContain('反例：');
        for (const { program, rejection } of guidePrograms.get(topic) ?? []) {
          if (rejection) expect(examples).not.toContain(program);
          else expect(examples).toContain(program);
        }
        return topic;
      }),
    );
    cursor = response.data.nextCursor;
    if (cursor) {
      expect(
        guide.read({ topics, cursor }, base, 'different-grant'),
      ).toMatchObject({ status: 'stale' });
      expect(
        guide.read({ topics: ['repair'], cursor }, base, 'grant'),
      ).toMatchObject({ status: 'stale' });
      expect(
        guide.read({ topics, cursor }, { ...base, revision: 2 }, 'grant'),
      ).toMatchObject({ status: 'stale' });
      expect(
        new GuidePages().read({ topics, cursor }, base, 'grant'),
      ).toMatchObject({ status: 'stale' });
    }
  } while (cursor);
  expect(visited).toEqual(topics);
});
