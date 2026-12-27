import { compileSource } from '@evidence/compiler';
import {
  ModelingGuideTopicSchema,
  ModelingReadGuideResponseSchema,
} from '@evidence/protocol/modeling';
import { createEmptyDomainModel, digestCanonicalJson } from '@evidence/schema';
import { expect, it } from 'vitest';
import {
  GuidePages,
  MODELING_GUIDE_VERSION,
  modelingGuides,
} from './guides.js';

const model = createEmptyDomainModel();
const base = { revision: 1, digest: digestCanonicalJson(model) };
const compile = (program: string) =>
  compileSource(program, {
    model,
    base,
    scope: { contexts: 'all', createContexts: true },
  });

it.each(
  Object.entries(modelingGuides).flatMap(
    ([topic, guide]) =>
      guide.eml?.map(({ program, rejection }, index) => ({
        topic,
        program,
        rejection,
        index: index + 1,
      })) ?? [],
  ),
)(
  'compiles or rejects the shipped $topic example $index',
  ({ program, rejection }) => {
    const result = compile(program);
    if (!rejection) {
      expect(result).toMatchObject({ status: 'ready' });
      return;
    }
    if (result.status === 'ready') throw Error('A counterexample compiled.');
    expect(
      (result.status === 'invalid'
        ? result.diagnostics
        : result.questions
      ).some(({ code }) => code === rejection),
    ).toBe(true);
  },
);

it('pages the nine bundled guides, refuses topic and grant changes, and never needs a workspace path', () => {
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
