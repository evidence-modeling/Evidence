import { compileSource } from '@evidence/compiler';
import { createModelSession } from '@evidence/model-session';
import {
  ModelingReadGuideRequestSchema,
  ModelingReadGuideResponseSchema,
} from '@evidence/protocol/modeling';
import { createEmptyDomainModel, digestCanonicalJson } from '@evidence/schema';
import { expect, it } from 'vitest';
import { References } from './inspect.js';
import { rehearse } from './rehearse.js';
import {
  MODELING_GUIDE_VERSION,
  diagnosticGuide,
  guideTitle,
  modelingGuides,
  readGuide,
} from './guides.js';

const model = createEmptyDomainModel();
const base = { revision: 0, digest: digestCanonicalJson(model) };
const scope = { contexts: 'all', createContexts: true } as const;

function openPage(path?: string) {
  const args = ModelingReadGuideRequestSchema.parse(
    path === undefined ? {} : { path },
  );
  const response = ModelingReadGuideResponseSchema.parse(readGuide(args, base));
  if (response.status !== 'ok') throw Error(response.status);
  return response.data;
}

it.each(
  Object.entries(modelingGuides).flatMap(([path, page]) =>
    (page.eml ?? []).map((example, index) => ({
      path,
      ...example,
      index: index + 1,
    })),
  ),
)(
  'prepares or rejects the shipped $path example $index without extra authority',
  ({ path, program, rejection }) => {
    const examples = openPage(path).examples ?? [];
    const result = compileSource(program, { model, base, scope });
    if (rejection) {
      expect(examples).not.toContain(program);
      if (result.status === 'ready') throw Error('A counterexample compiled.');
      expect(result.status).toBe(rejection.status);
      const issues =
        result.status === 'invalid' ? result.diagnostics : result.questions;
      expect(issues).toContainEqual(
        expect.objectContaining({ code: rejection.code }),
      );
      return;
    }
    expect(examples).toContain(program);
    if (result.status !== 'ready') throw Error(JSON.stringify(result));
    const session = createModelSession({ document: model });
    const prepared = session.preparePlan(result.plan, scope);
    if (prepared.status !== 'prepared') throw Error(JSON.stringify(prepared));
    expect(session.getDocument()).toBe(model);
  },
);

it('rehearses the shipped end-to-end draft and rejects its recorded short return at the same guard', () => {
  const firstDraft = openPage().related.find(
    ({ path }) => path === 'methods/first-draft',
  );
  if (!firstDraft) throw Error('The index must lead to the first-draft guide.');
  const repairReturn = openPage(firstDraft.path).related.find(
    ({ path }) => path === 'patterns/repair-return',
  );
  if (!repairReturn)
    throw Error('The first-draft guide must link to a complete example.');
  const [program] = openPage(repairReturn.path).examples ?? [];
  if (!program) throw Error('The first-draft example must publish a program.');
  const compiled = compileSource(program, { model, base, scope });
  if (compiled.status !== 'ready') throw Error(JSON.stringify(compiled));
  const prepared = createModelSession({ document: model }).preparePlan(
    compiled.plan,
    scope,
  );
  if (prepared.status !== 'prepared') throw Error(JSON.stringify(prepared));
  const document = prepared.document;
  const [story] = document.stories;
  const [rule] = document.rules;
  const [counterexample] = rule?.counterexamples ?? [];
  if (!story || !rule || !counterexample?.inputs)
    throw Error('Incomplete guide example.');
  const target = { storyId: story.id, stepId: 'returned' };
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

it('reaches every bundled page from the default index using accurate, actionable links', () => {
  const index = openPage();
  expect(index).toMatchObject({
    path: 'index',
    kind: 'index',
    version: MODELING_GUIDE_VERSION,
  });
  expect(index.examples).toBeUndefined();
  const visited = new Set<string>();
  const pending = [index];
  for (const page of pending) {
    if (visited.has(page.path)) continue;
    visited.add(page.path);
    expect(page.text.trim()).not.toBe('');
    const links = new Set<string>();
    for (const { path, title, when } of page.related) {
      expect(path).not.toBe(page.path);
      expect(links.has(path)).toBe(false);
      expect(when.trim()).not.toBe('');
      links.add(path);
      const linked = openPage(path);
      expect(linked).toMatchObject({ path, title, version: index.version });
      expect(guideTitle(path)).toBe(title);
      if (!visited.has(path)) pending.push(linked);
    }
  }
  expect(visited).toEqual(new Set(Object.keys(modelingGuides)));
});

it.each([
  '',
  'unshipped/page',
  '../eml/journey',
  'eml/../index',
  'eml/%2e%2e/index',
  '/eml/journey',
  'eml\\journey',
  'eml//journey',
  'constructor',
  '__proto__',
])(
  'recovers from unknown or non-exact guide path %j without resolving it',
  (path) => {
    const response = ModelingReadGuideResponseSchema.parse(
      readGuide({ path }, base),
    );
    expect(response).toEqual({
      status: 'invalid_arguments',
      reason: 'guide.not_found',
      next: { path: 'index' },
    });
    if (response.status !== 'invalid_arguments') throw Error(response.status);
    expect(openPage(response.next.path).kind).toBe('index');
    expect(guideTitle(path)).toBeUndefined();
  },
);

it.each([
  ['syntax.character', 'diagnostics/syntax'],
  ['syntax.statement', 'diagnostics/syntax'],
  ['reference.invalid', 'diagnostics/references'],
  ['role.notFound', 'diagnostics/references'],
  ['rule.cycle', 'diagnostics/semantics'],
  ['evidence.issuer', 'diagnostics/evidence'],
  ['confirmation.intermediate', 'diagnostics/evidence'],
  ['channel.subject', 'diagnostics/evidence'],
  ['patch.matches', 'diagnostics/repair'],
])('links %s to a bundled diagnostic document', (code, path) => {
  expect(diagnosticGuide(code)).toBe(path);
  expect(openPage(path).kind).toBe('diagnostic');
});

it('omits guide suggestions for unrecognized diagnostic families', () => {
  expect(diagnosticGuide('unrecognized.issue')).toBeUndefined();
  expect(diagnosticGuide('constructor.issue')).toBeUndefined();
});
