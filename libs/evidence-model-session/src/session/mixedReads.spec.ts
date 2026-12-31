import { expect, it } from 'vitest';
import type { ChangeCommand } from '@evidence/model-core/change-plan';
import {
  createPaymentSource,
  issueScene,
  createProcurementModel,
  storyExecutionIndex,
} from '@evidence/model-core/testing';
import type { Assumption, DomainJourneyAST } from '@evidence/schema';
import {
  applyStoryCatalog,
  authoredStories,
  upsertStoryComposition,
} from '@evidence/model-core';
import { FlowRenameRequestSchema } from '../operators/inputSchemas.js';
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
  const story = createPaymentSource();
  const contract = issueScene(story).steps[0]!;
  story.scenes[0].steps.push({
    kind: 'operation',
    id: 'verify',
    operation: { action: 'read', cardinality: 'one' },
    actorRef: contract.actorRef,
    activity: '核对协议',
    objectRef: contract.objectRef,
    scope: 'authorized',
    targetRef: contract.id,
  });
  applyStoryCatalog(document, [story]);
  return { document, story, session: createModelSession({ document }) };
}

it('edits a mixed query in its source and prevents independent creation, reassignment or rename', () => {
  const { document, session } = paymentWithQuery();
  const read = storyExecutionIndex(document).readStories[0]!;
  expect(() =>
    FlowRenameRequestSchema.parse({
      source: { kind: 'read_story', id: read.id },
      mode: 'title',
      newTitle: '只修改查询',
    }),
  ).toThrow();
  for (const invalid of [
    read,
    { ...read, id: 'another-read' },
    { ...read, fulfillmentStoryRef: 'another-story' },
  ]) {
    const command = JSON.parse(
      JSON.stringify({ op: 'read_story', story: invalid }),
    );
    expect(apply(session, command)).toMatchObject({ status: 'invalid' });
    expect(session.getDocument()).toBe(document);
  }
  const description = '核对原始协议';
  const activity = '复核签约记录';
  const [edited] = authoredStories(document);
  edited.description = description;
  const query = edited.scenes[0].steps.at(-1)!;
  if (query.kind !== 'operation' || query.operation.action !== 'read')
    throw Error('Expected a query');
  query.activity = activity;
  const result = apply(session, { op: 'edit_story_sources', upsert: [edited] });
  expect(result.status).toBe('applied');
  const saved = session.getDocument();
  expect(authoredStories(saved)).toEqual([edited]);
  expect(storyExecutionIndex(saved).issueStories).toEqual([
    { ...storyExecutionIndex(document).issueStories[0], description },
  ]);
  expect(storyExecutionIndex(saved).readStories).toEqual([
    { ...read, steps: [{ ...read.steps[0], activity }] },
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
  const saved = session.getDocument();
  expect(authoredStories(saved)).toEqual([{ ...story, id: rename.newId }]);
  expect(storyExecutionIndex(saved).issueStories).toMatchObject([
    { id: rename.newId },
  ]);
  expect(storyExecutionIndex(saved).readStories).toMatchObject([
    { id: rename.newId, fulfillmentStoryRef: rename.newId },
  ]);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(document);
});

it.each(['composition', 'story'] as const)(
  'validates new assumptions after deleting an unrelated %s',
  (kind) => {
    const document = createProcurementModel();
    const story = createPaymentSource();
    const retired = { ...createPaymentSource(), id: 'retired-payment' };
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
    const sources = authoredStories(document);
    applyStoryCatalog(document, sources);
    const payment = sources.find(({ id }) => id === story.id)!;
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
      op: 'edit_story_sources',
      upsert: [{ ...payment, assumptionRefs: [assumption.id] }],
    };
    const remove: ChangeCommand = {
      op: 'delete_flows',
      storyIds: [kind === 'composition' ? journey.id : retired.id],
    };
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
    expect(authoredStories(saved).map(({ id }) => id)).toEqual(
      kind === 'composition' ? [story.id, retired.id] : [story.id],
    );
    expect(storyExecutionIndex(saved).businessStories).toEqual([]);
    expect(saved.stories[0]!.assumptionRefs).toEqual([assumption.id]);
    expect(saved.assumptions).toEqual([assumption]);
  },
);
