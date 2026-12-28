import { compileSource } from '@evidence/compiler';
import { createModelSession } from '@evidence/model-session';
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
