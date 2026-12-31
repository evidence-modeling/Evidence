import { expect, it } from 'vitest';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import { applyStoryCatalog, authoredStories } from '@evidence/model-core';
import {
  storySources,
  catalogIds,
  createCatalogModel,
  issueScene,
} from '@evidence/model-core/testing';
import { createModelSession } from '@evidence/model-session';
import type { Story, StoryContent } from '@evidence/schema';
import { storyCorrection } from './storyCorrection';

function story(id: string, steps: StoryContent[]): Story {
  return {
    type: 'story',
    id,
    title: id,
    provenance: 'simulation',
    inputs: {},
    scenes: [{ id: 'main', title: id, steps }],
  };
}

function fixture() {
  const document = createDesktopStoryFixture();
  for (const [i, step] of issueScene(document.stories[0]!).steps.entries()) {
    step.asOf = `2026-11-10T0${i + 6}:00:00Z`;
  }
  const [original] = authoredStories(document);
  const order = story('order', [
    { kind: 'narrative', id: 'terms', text: '先签约' },
    { kind: 'reference', id: 'purchase', storyRef: original!.id, bindings: {} },
  ]);
  const root = story(
    'twice',
    ['first', 'next.batch'].map((id) => ({
      kind: 'reference',
      id,
      storyRef: order.id,
      bindings: {},
    })),
  );
  const user = story('user', [
    { kind: 'reference', id: 'both', storyRef: root.id, bindings: {} },
  ]);
  applyStoryCatalog(document, [original!, order, root, user]);
  const step = storySources(document).fulfillmentStories[0]!.steps[1]!;
  if (step.operation !== 'issue') throw Error('Expected delivery request');
  const sceneId = 'next.batch.purchase';
  const line = {
    key: `${sceneId}#${step.id}`,
    text: step.activity,
    operation: { sceneId, step, entityId: step.evidenceRef },
  };
  return { document, line, root, order };
}

it('changes only the selected nested call, retaining earlier samples and previewing transitive callers', () => {
  const { document, line, root, order } = fixture();
  const session = createModelSession({ document });
  const plan = storyCorrection(document, root.id, line);
  const field = plan.targets.find((item) => item.id === 'field:expired_at')!;
  expect(() => plan.preview(field, 'instance', '明天')).toThrow('timestamp');
  const timestamp = '2026-11-12T09:00:00Z';
  const local = plan.preview(field, 'instance', timestamp);
  expect(local.affected.map(({ id }) => id).sort()).toEqual(['twice', 'user']);
  const source = plan.preview(field, 'definition', timestamp);
  expect(source.affected.map(({ id }) => id).sort()).toEqual([
    'order',
    'procurement',
    'twice',
    'user',
  ]);
  const changed = session.dispatch(local.command).document;
  const draft = storyCorrection(changed, root.id, {
    key: 'next.batch.terms',
    text: '先签约',
  });
  const result = session.dispatch(
    draft.preview(draft.targets[0]!, 'instance', '签两份合同').command,
  );
  const stories = authoredStories(result.document);
  expect(stories.find(({ id }) => id === order.id)).toEqual(order);
  expect(stories.find(({ id }) => id === root.id)!.scenes[0]!.steps).toEqual([
    root.scenes[0]!.steps[0],
    {
      ...root.scenes[0]!.steps[1],
      overrides: {
        narratives: { terms: '签两份合同' },
        steps: { 'purchase.step-2': { values: { expired_at: timestamp } } },
      },
    },
  ]);
  const calls = storySources(result.document).businessStories.find(
    ({ id }) => id === root.id,
  )!;
  expect(calls.scenes[0]).toMatchObject({ text: '先签约' });
  expect(calls.scenes[2]).toMatchObject({ text: '签两份合同' });
  const other = createModelSession({ document }).dispatch(
    source.command,
  ).document;
  expect(storySources(other).fulfillmentStories[0]!.steps[1]).toMatchObject({
    values: { expired_at: timestamp },
  });
});

it('routes the business start time through asOf, and changes a field display name without replacing its values', () => {
  const { document, root, line } = fixture();
  const plan = storyCorrection(document, root.id, line);
  const clock = plan.targets.find((item) => item.id === 'field:started_at')!;
  expect(() => plan.preview(clock, 'instance', '2026-11-09T10:00:00Z')).toThrow(
    /next\.batch\.purchase#step-2 must not precede next\.batch\.purchase#step-1/,
  );
  const timestamp = '2026-11-10T07:30:00Z';
  const preview = plan.preview(clock, 'instance', timestamp);
  const next = createModelSession({ document }).dispatch(
    preview.command,
  ).document;
  const local = authoredStories(next).find(({ id }) => id === root.id)!;
  expect(local.scenes[0]!.steps[1]).toMatchObject({
    overrides: { steps: { 'purchase.step-2': { asOf: timestamp } } },
  });
  const field = plan.targets.find((item) => item.id === 'label:expired_at')!;
  const label = plan.preview(field, 'definition', '交货期限');
  const saved = createModelSession({ document }).dispatch(
    label.command,
  ).document;
  expect(
    saved.entities.find(({ id }) => id === line.operation.entityId)?.attributes,
  ).toContainEqual(
    expect.objectContaining({ name: 'expired_at', label: '交货期限' }),
  );
  expect(saved.stories).toEqual(document.stories);
});

it('edits a mixed inline operation without creating a second override for the same step', () => {
  const document = createCatalogModel();
  const mixed = story('mixed', [
    { kind: 'narrative', id: 'note', text: '准备资料' },
    {
      kind: 'operation',
      id: 'add',
      actorRef: catalogIds.ops,
      activity: '添加出版社',
      objectRef: catalogIds.publisher,
      operation: { action: 'create' },
      values: { status: 'draft' },
    },
  ]);
  const caller = story('caller', [
    {
      kind: 'reference',
      id: 'register',
      storyRef: mixed.id,
      bindings: {},
      overrides: { steps: { add: { values: { status: 'active' } } } },
    },
  ]);
  applyStoryCatalog(document, [caller, mixed]);
  const set = storySources(document);
  const call = set.businessStories.find(({ id }) => id === caller.id)!
    .scenes[1]!;
  if (call.kind === 'narrative') throw Error('Expected inline operation');
  const step = set.domainStories.find(({ id }) => id === call.storyRef)!
    .steps[0]!;
  const plan = storyCorrection(document, caller.id, {
    key: 'register.add#add',
    text: step.activity,
    operation: { sceneId: call.id, step, entityId: catalogIds.publisher },
  });
  const change = plan.preview(plan.targets[0]!, 'instance', '登记出版单位');
  const result = createModelSession({ document }).dispatch(
    change.command,
  ).document;
  const saved = authoredStories(result).find(({ id }) => id === caller.id)!;
  expect(saved.scenes[0]!.steps[0]).toMatchObject({
    overrides: {
      steps: { add: { text: '登记出版单位', values: { status: 'active' } } },
    },
  });
  expect(authoredStories(result)).toContainEqual(mixed);
});

it('rejects invalid CEL before committing a global rule and reports all dependent stories', () => {
  const { document, line, root } = fixture();
  const plan = storyCorrection(document, root.id, line);
  const rule = plan.targets.find(({ kind }) => kind === 'rule')!;
  expect(() => plan.preview(rule, 'definition', 'request.')).toThrow(
    '规则表达式',
  );
  const expression = 'confirmation.confirmed_at < request.expired_at';
  const preview = plan.preview(rule, 'definition', expression);
  expect(preview.affected.map(({ id }) => id).sort()).toEqual([
    'order',
    'procurement',
    'twice',
    'user',
  ]);
  const session = createModelSession({ document });
  expect(session.dispatch(preview.command).document.rules[0]!.expression).toBe(
    expression,
  );
});

it('protects recorded content even when a simulated caller proposes a correction', () => {
  const recorded = story('recorded', [
    { kind: 'narrative', id: 'fact', text: '当日签约' },
  ]);
  recorded.provenance = 'record';
  const caller = story('caller', [
    { kind: 'reference', id: 'day', storyRef: recorded.id, bindings: {} },
  ]);
  const document = createDesktopStoryFixture();
  applyStoryCatalog(document, [recorded, caller]);
  const plan = storyCorrection(document, caller.id, {
    key: 'day.fact',
    text: '当日签约',
  });
  expect(() =>
    plan.preview(plan.targets[0]!, 'definition', '次日签约'),
  ).toThrow('真实记录');
  const override = plan.preview(plan.targets[0]!, 'instance', '次日签约');
  const after = createModelSession({ document }).dispatch(
    override.command,
  ).document;
  expect(authoredStories(after)).toContainEqual(recorded);
  expect(
    storySources(after).businessStories.find(({ id }) => id === caller.id)
      ?.scenes[0],
  ).toMatchObject({ text: '次日签约' });
});
