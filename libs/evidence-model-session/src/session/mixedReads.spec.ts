import { expect, it } from 'vitest';
import type { ChangeCommand } from '@evidence/model-core/change-plan';
import {
  createPaymentStory,
  createProcurementModel,
} from '@evidence/model-core/testing';
import type { Assumption, DomainJourneyAST } from '@evidence/schema';
import {
  applyStorySources,
  storySources,
  upsertStoryComposition,
} from '@evidence/model-core';
import { previewFlowRename } from '../operators/renameFlow.js';
import { createModelSession, type ModelSession } from './createModelSession.js';

const host = {
  contexts: 'all',
  createContexts: true,
  allowHostCommands: true,
} as const;
const origin = { kind: 'ui', action: '修改付款流程' } as const;

function apply(session: ModelSession, ...commands: ChangeCommand[]) {
  return session.applyPlan(
    {
      base: session.version(),
      reads: [],
      writes: [],
      commands: commands.map((command) => ({ origin, command })),
      requiredDecisions: [],
      affectedFlows: [],
    },
    host,
  );
}

function paymentWithQuery() {
  const document = createProcurementModel();
  const payment = createPaymentStory();
  document.stories.push(payment);
  const set = storySources(document);
  const story = set.fulfillmentStories[0]!;
  const contract = payment.steps[0]!;
  story.steps.push({
    id: 'verify',
    operation: 'read',
    actorRef: contract.actorRef,
    activity: '核对协议',
    evidenceRef: contract.workObjectRef,
    scope: 'authorized',
    targetRef: contract.id,
  });
  applyStorySources(document, set);
  return { document, story, session: createModelSession({ document }) };
}

it('edits a mixed query in its source and prevents independent creation, reassignment or rename', () => {
  const { document, story, session } = paymentWithQuery();
  const read = document.readStories[0]!;
  expect(() =>
    previewFlowRename(document, {
      source: { kind: 'read_story', id: read.id },
      mode: 'title',
      newTitle: '只修改查询',
    }),
  ).toThrow(/所属履约故事/);
  for (const invalid of [
    { ...read, id: 'another-read' },
    { ...read, fulfillmentStoryRef: 'another-story' },
  ]) {
    expect(apply(session, { op: 'read_story', story: invalid })).toMatchObject({
      status: 'invalid',
    });
    expect(session.getDocument()).toBe(document);
  }
  const description = '核对原始协议';
  const activity = '复核签约记录';
  const result = apply(
    session,
    { op: 'describe_flow', type: 'read_story', id: read.id, description },
    {
      op: 'read_story',
      story: { ...read, steps: [{ ...read.steps[0]!, activity }] },
    },
  );
  expect(result.status).toBe('applied');
  expect(storySources(session.getDocument()).fulfillmentStories).toEqual([
    {
      ...story,
      description,
      steps: [...story.steps.slice(0, -1), { ...story.steps.at(-1), activity }],
    },
  ]);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(document);
});

it('keeps edits to the issue and query indexes together on owner rename', () => {
  const { document, story, session } = paymentWithQuery();
  const rename = {
    source: { kind: 'story', id: story.id },
    mode: 'id',
    newId: 'renamed-payment',
  } as const;
  const { previewRevision } = previewFlowRename(document, rename);
  session.dispatch({
    operator: 'rename_flow',
    input: { rename, previewRevision },
  });
  expect(storySources(session.getDocument()).fulfillmentStories).toEqual([
    { ...story, id: rename.newId },
  ]);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(document);
});

it.each(['journey', 'story'] as const)(
  'validates new assumptions after deleting an unrelated %s',
  (kind) => {
    const document = createProcurementModel();
    const story = createPaymentStory();
    const retired = { ...createPaymentStory(), id: 'retired-payment' };
    document.stories.push(story, retired);
    const journey: DomainJourneyAST = {
      type: 'journey',
      id: 'retired-payment-replay',
      title: '旧版付款重演',
      rootStoryId: retired.id,
      roleBindings: [],
      prerequisiteBindings: [],
    };
    upsertStoryComposition(document, journey);
    const assumption: Assumption = {
      type: 'assumption',
      id: 'payment-window',
      category: 'deadline_and_breach',
      impact: 'high',
      status: 'ai_assumed',
      summary: '付款时限',
      rationale: '合同未明确付款时限。',
      currentChoice: '一小时',
      alternatives: [
        { id: 'one-day', label: '一天', businessEffect: '延后违约判断。' },
      ],
      targetRefs: [{ storyId: story.id, stepId: 'request' }],
    };
    const session = createModelSession({ document });
    const update: ChangeCommand = {
      op: 'story',
      story: { ...story, assumptionRefs: [assumption.id] },
    };
    const remove: ChangeCommand =
      kind === 'journey'
        ? { op: 'delete_flows', journeyIds: [journey.id] }
        : { op: 'delete_flows', storyIds: [retired.id] };
    expect(apply(session, update, remove)).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'story.reviewReference' }],
    });
    expect(session.getDocument()).toBe(document);
    expect(
      apply(session, update, remove, {
        op: 'record_assumptions',
        assumptions: [assumption],
      }).status,
    ).toBe('applied');
    const saved = session.getDocument();
    expect(saved.stories.map(({ id }) => id)).toEqual(
      kind === 'journey' ? [story.id, retired.id] : [story.id],
    );
    expect(storySources(saved).businessStories).toEqual([]);
    expect(saved.stories[0]!.assumptionRefs).toEqual([assumption.id]);
    expect(saved.assumptions).toEqual([assumption]);
  },
);
