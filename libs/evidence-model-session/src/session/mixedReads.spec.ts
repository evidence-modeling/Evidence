import { expect, it } from 'vitest';
import type { ChangeCommand } from '@evidence/model-core/change-plan';
import {
  createPaymentStory,
  createProcurementModel,
} from '@evidence/model-core/testing';
import type {
  Assumption,
  DomainJourneyAST,
  DomainModelDocument,
  ReadStoryAST,
} from '@evidence/schema';
import { createReadStorySynthesizer } from '../operators/readStorySynthesizer.js';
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

function paymentWithReads() {
  const document = createProcurementModel();
  const story = createPaymentStory();
  document.stories.push(story);
  const project = ({ manifest, stories }: DomainModelDocument) => {
    const payment = stories[0]!;
    return payment.steps.slice(0, 2).map<ReadStoryAST>((step) => ({
      type: 'read_story',
      id: `read-${step.id}`,
      title: `${manifest.name} · ${payment.title}`,
      origin: 'ai_derived',
      primaryContextRef: payment.primaryContextRef,
      prerequisites: [{ storyId: payment.id }],
      steps: [
        {
          id: 'read',
          sequence: 1,
          readKind: 'canonical_detail',
          actorRef: step.actorRef,
          targetEntityRef: step.workObjectRef,
          sourceStepRef: `${payment.id}#${step.id}`,
        },
      ],
    }));
  };
  document.readStories = project(document);
  const session = createModelSession({
    document,
    maintainReads: createReadStorySynthesizer(project),
  });
  return { document, story, session };
}

it('synchronizes derived reads without accepting an authored replacement', () => {
  const { document, story } = paymentWithReads();
  const [derived, old] = document.readStories;
  const authored: ReadStoryAST = {
    ...old!,
    origin: 'authored',
    steps: [{ ...old!.steps[0]!, deniedActorRefs: [story.steps[0]!.actorRef] }],
  };
  const before = { ...document, readStories: [derived!, authored] };
  const session = createModelSession({ document: before });
  const replacement: ReadStoryAST = { ...derived!, title: '重新生成的查阅' };
  const spoofed: ReadStoryAST = {
    ...authored,
    origin: 'ai_derived',
    title: '覆盖已有授权',
    steps: [{ ...authored.steps[0]!, deniedActorRefs: [] }],
  };
  session.syncReads([replacement, spoofed]);
  const after = session.getDocument();
  expect(after.readStories.find(({ id }) => id === authored.id)).toBe(authored);
  expect(after.readStories).toContainEqual(replacement);
  const version = session.version();
  session.syncReads([replacement]);
  expect(session.getDocument()).toBe(after);
  expect(session.version()).toEqual(version);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(before);
  expect(session.redo()).toBe(true);
  expect(session.getDocument()).toBe(after);
});

it.each(['manifest', 'story'] as const)(
  'keeps an explicitly deleted companion read absent when a %s change refreshes other reads',
  (edit) => {
    const { document, story, session } = paymentWithReads();
    const [removed, remaining] = document.readStories;
    const newName = '修订采购模型';
    const newTitle = '修订付款故事';
    const other: ChangeCommand =
      edit === 'manifest'
        ? { op: 'update_model_manifest', name: newName }
        : { op: 'story', story: { ...story, title: newTitle } };
    const result = apply(session, other, {
      op: 'delete_flows',
      storyIds: [removed!.id],
    });
    expect(result.status).toBe('applied');
    const saved = session.getDocument();
    const name = edit === 'manifest' ? newName : document.manifest.name;
    const title = edit === 'story' ? newTitle : story.title;
    expect(saved.manifest.name).toBe(name);
    expect(saved.stories[0]!.title).toBe(title);
    expect(saved.readStories).toEqual([
      { ...remaining, title: `${name} · ${title}` },
    ]);
    expect(session.undo()).toBe(true);
    expect(session.getDocument()).toEqual(document);
  },
);

it('keeps explicitly edited and newly recorded reads when their source is refreshed', () => {
  const { document, story, session } = paymentWithReads();
  const [existing, remaining] = document.readStories;
  const title = '修改付款故事';
  const description = '核对签署记录';
  const added = { ...existing!, id: 'read-sign-review', title: '复核协议' };
  const result = apply(
    session,
    { op: 'story', story: { ...story, title } },
    { op: 'describe_flow', type: 'read_story', id: existing!.id, description },
    { op: 'read_story', story: added },
  );
  expect(result.status).toBe('applied');
  expect(session.getDocument().readStories).toEqual([
    { ...existing, description, title: `${document.manifest.name} · ${title}` },
    { ...remaining, title: `${document.manifest.name} · ${title}` },
    added,
  ]);
});

it('keeps baseline order and unrelated descriptions when mixed source edits cancel', () => {
  const { document, story, session } = paymentWithReads();
  const [first, second] = document.readStories;
  const describe = (id: string, description: string | null) =>
    ({
      op: 'describe_flow',
      type: 'read_story',
      id,
      description,
    }) as const;
  expect(apply(session, describe(first!.id, '核对签署记录')).status).toBe(
    'applied',
  );
  const before = session.getDocument();
  expect(
    apply(session, { op: 'update_model_manifest', name: '临时名称' }).status,
  ).toBe('applied');
  expect(session.undo()).toBe(true);
  const result = apply(
    session,
    { op: 'story', story: { ...story, title: '临时付款' } },
    { op: 'story', story },
    describe(second!.id, null),
  );
  expect(result.status).toBe('unchanged');
  expect(session.getDocument()).toBe(before);
  expect(session.canRedo()).toBe(true);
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
    document.journeys.push(journey);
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
    expect(saved.journeys).toEqual([]);
    expect(saved.stories[0]!.assumptionRefs).toEqual([assumption.id]);
    expect(saved.assumptions).toEqual([assumption]);
  },
);
