import { expect, it, vi } from 'vitest';
import {
  authoredStories,
  issuanceFacts,
  queryPrograms,
  storyCompositions,
} from '@evidence/model-core';
import {
  catalogIds,
  createCatalogModel,
  createPaymentSource,
  createProcurementModel,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import type { ChangePlan } from '@evidence/model-core/change-plan';
import { createEmptyDomainModel, type Story } from '@evidence/schema';
import { previewFlowRename } from '../operators/renameFlow.js';
import { replayStory } from '../testing/replayStory.js';
import { prepareCommittedTransaction } from './transactions.js';
import { createModelSession } from './createModelSession.js';

const narrative: Story['scenes'][number] = {
  id: 'decision',
  title: '决定出版',
  steps: [{ kind: 'narrative', id: 'decision', text: '团队确认出版计划。' }],
};
const record: Story = {
  type: 'story',
  id: 'publish-record',
  title: '筹备出版',
  provenance: 'record',
  inputs: {},
  scenes: [narrative],
};

it('records and replays a purely narrative edit as an ordinary reversible transaction', () => {
  const before = createEmptyDomainModel();
  const writer = createModelSession({ document: before });
  const replica = createModelSession({ document: before });
  const command = {
    operator: 'upsert_stories' as const,
    input: { storySources: { upsert: [record] } },
  };
  const { document, transaction } = writer.dispatch(command);
  expect(transaction).toMatchObject({
    affectedIds: [record.id],
    createdIds: [record.id],
  });
  expect(authoredStories(document)).toEqual([record]);
  expect(issuanceFacts(document)).toEqual([]);
  expect(queryPrograms(document)).toEqual([]);
  expect(storyCompositions(document)).toEqual([]);
  expect(writer.undo()).toBe(true);
  expect(writer.getDocument()).toBe(before);
  expect(writer.redo()).toBe(true);
  expect(writer.getDocument()).toBe(document);

  const prepared = prepareCommittedTransaction(
    before,
    {
      baseline: before,
      operator: 'upsert_stories',
      rationale: '记录出版决定',
      command,
    },
    'mcp',
  );
  expect(prepared.transaction).not.toBeNull();
  replica.applyCommittedTransaction(prepared.transaction!);
  expect(replica.getDocument()).toEqual(document);
  expect(replica.undo()).toBe(true);
  expect(replica.getDocument()).toBe(before);
  expect(replica.redo()).toBe(true);
  expect(replica.getDocument()).toEqual(document);
});

const replayModel = createRehearsablePaymentModel();
replayModel.stories.push(replayStory(replayModel.stories[0]));

it.each([
  {
    stories: [{ kind: 'fulfillment', storyId: 'payment', cast: [] }],
  },
  { journeys: storyCompositions(replayModel) },
  {
    descriptions: [{ type: 'story', id: 'payment', description: '付款说明' }],
  },
])(
  'rejects retired writes %o without committing the source portion',
  (retired) => {
    const document = createRehearsablePaymentModel();
    const session = createModelSession({ document });
    expect(() =>
      session.dispatch({
        operator: 'upsert_stories',
        input: { storySources: { upsert: [record] }, ...retired },
      }),
    ).toThrow();
    expect(session.getDocument()).toBe(document);
    expect(session.canUndo()).toBe(false);
  },
);

it.each([{ journeyIds: [] }, { deleteJourneys: true }])(
  'rejects retired delete options %o before deleting a story',
  (retired) => {
    const session = createModelSession({ document: createEmptyDomainModel() });
    const { document } = session.dispatch({
      operator: 'upsert_stories',
      input: { storySources: { upsert: [record] } },
    });
    expect(() =>
      session.dispatch({
        operator: 'delete_stories',
        input: { storyIds: [record.id], ...retired },
      }),
    ).toThrow();
    expect(session.getDocument()).toBe(document);
    expect(session.undo()).toBe(true);
    expect(authoredStories(session.getDocument())).toEqual([]);
  },
);

const { context, publisher, ops, admin } = catalogIds;
const createPublisher: Story = {
  type: 'story',
  id: 'create-publisher',
  title: '新建出版社',
  contextRef: context,
  rootEntityRef: publisher,
  inputs: {},
  scenes: [
    {
      id: 'main',
      title: '新建出版社',
      steps: [
        {
          kind: 'operation',
          id: 'draft',
          operation: { action: 'create' },
          objectRef: publisher,
          actorRef: ops,
          activity: '新建出版社草稿。',
          values: { status: 'draft' },
        },
      ],
    },
  ],
};
const editPublisher: Story = {
  type: 'story',
  id: 'edit-publisher',
  title: '更新出版社',
  contextRef: context,
  rootEntityRef: publisher,
  inputs: { publisher },
  scenes: [
    {
      id: 'main',
      title: '更新出版社',
      steps: [
        {
          kind: 'operation',
          id: 'update',
          operation: { action: 'update', mode: 'partial' },
          objectRef: publisher,
          actorRef: admin,
          activity: '更新出版社出版状态。',
          targetRef: 'input.publisher',
          values: { status: 'draft' },
        },
      ],
    },
  ],
};

it('stages callers and operations together and blocks broken scene references without changing history', () => {
  const document = createCatalogModel();
  const procurement = createProcurementModel();
  document.entities.push(...procurement.entities);
  document.relationships.push(...procurement.relationships);
  document.rules.push(...procurement.rules);
  document.manifest.entryContextRefs.push(
    ...procurement.manifest.entryContextRefs,
  );
  const session = createModelSession({ document });
  const payment = createPaymentSource();
  const edit = {
    id: 'edit',
    kind: 'reference',
    storyRef: editPublisher.id,
    bindings: { publisher: 'second#draft' },
  } as const;
  const second = {
    id: 'second',
    kind: 'reference',
    storyRef: createPublisher.id,
    bindings: {},
  } as const;
  const drafts = {
    id: 'drafts',
    title: '建立草稿',
    steps: [{ ...second, id: 'first' }, second],
  };
  const update = { id: 'edit', title: '修改第二份草稿', steps: [edit] };
  const pay: Story['scenes'][number] = {
    id: 'payment',
    title: '付款',
    steps: [
      { id: 'payment', kind: 'reference', storyRef: payment.id, bindings: {} },
    ],
  };
  const linked: Story = {
    ...record,
    scenes: [narrative, drafts, update, pay],
  };
  const { document: linkedDocument, transaction } = session.dispatch({
    operator: 'upsert_stories',
    input: {
      storySources: {
        upsert: [linked, editPublisher, payment, createPublisher],
      },
    },
  });
  expect(transaction?.createdIds).toEqual(
    expect.arrayContaining([
      linked.id,
      createPublisher.id,
      editPublisher.id,
      payment.id,
    ]),
  );
  expect(authoredStories(linkedDocument)).toContainEqual(linked);
  const version = session.version();
  const listener = vi.fn();
  session.subscribe(listener);

  // The first call produces an identically named step, but it is a different instance.
  const editedPayment = authoredStories(linkedDocument).find(
    (story) => story.id === payment.id,
  )!;
  const sign = editedPayment.scenes[0]!.steps[0]!;
  if (sign.kind !== 'operation') throw new Error('Expected signing operation');
  sign.activity = '不应保存';
  expect(() =>
    session.dispatch({
      operator: 'upsert_stories',
      input: {
        storySources: {
          upsert: [
            editedPayment,
            {
              ...linked,
              scenes: [
                narrative,
                { ...drafts, steps: drafts.steps.slice(0, 1) },
                update,
                pay,
              ],
            },
          ],
        },
      },
    }),
  ).toThrow(/second#draft/);
  expect(() =>
    session.dispatch({
      operator: 'delete_stories',
      input: { storyIds: [createPublisher.id], cascade: true },
    }),
  ).toThrow(/create-publisher/);
  expect(session.getDocument()).toBe(linkedDocument);
  expect(session.version()).toEqual(version);
  expect(listener).not.toHaveBeenCalled();

  const repaired: Story = {
    ...linked,
    scenes: [
      narrative,
      {
        ...update,
        steps: [{ ...edit, bindings: { publisher: 'input.publisher' } }],
      },
      pay,
    ],
    inputs: { publisher },
  };
  const { document: repairedDocument } = session.dispatch({
    operator: 'upsert_stories',
    input: {
      storySources: {
        upsert: [repaired],
        remove: [{ type: createPublisher.type, id: createPublisher.id }],
      },
    },
  });
  const sources = authoredStories(repairedDocument);
  expect(sources.map(({ id }) => id)).not.toContain(createPublisher.id);
  expect(sources).toContainEqual(repaired);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(linkedDocument);
  expect(session.redo()).toBe(true);
  expect(session.getDocument()).toBe(repairedDocument);
});

it('does not let an authoring origin or a partial context grant authorize source edits', () => {
  const document = createCatalogModel();
  const session = createModelSession({ document });
  const plan: ChangePlan = {
    base: session.version(),
    reads: [],
    writes: [],
    requiredDecisions: [],
    affectedFlows: [],
    commands: [
      {
        origin: { kind: 'operator', name: 'upsert_stories' },
        command: { op: 'edit_story_sources', upsert: [record] },
      },
    ],
  };
  expect(
    session.applyPlan(plan, { contexts: 'all', createContexts: true }),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'transaction.invalidSource' }],
  });
  expect(
    session.applyPlan(plan, {
      contexts: [context],
      createContexts: false,
      allowHostCommands: true,
    }),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'transaction.invalidSource' }],
  });
  expect(session.getDocument()).toBe(document);
  expect(session.canUndo()).toBe(false);
});

it('rejects a replay that would replace a newer narrative with another valid narrative', () => {
  const baseline = createEmptyDomainModel();
  const session = createModelSession({ document: baseline });
  const { transaction } = prepareCommittedTransaction(
    baseline,
    {
      baseline,
      operator: 'upsert_stories',
      rationale: '记录外部补充叙述',
      command: {
        operator: 'upsert_stories',
        input: {
          storySources: { upsert: [{ ...record, id: 'external-record' }] },
        },
      },
    },
    'mcp',
  );
  if (!transaction) throw new Error('Expected an external transaction');
  const { document } = session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [record] } },
  });
  const version = session.version();
  const listener = vi.fn();
  session.subscribe(listener);
  const validPrefix = prepareCommittedTransaction(
    document,
    {
      baseline: document,
      operator: 'update_model_manifest',
      rationale: '本批次先更新模型名称',
      command: {
        operator: 'update_model_manifest',
        input: { name: '未提交的名称' },
      },
    },
    'mcp',
  ).transaction;
  if (!validPrefix) throw new Error('Expected a valid prefix transaction');
  expect(() =>
    session.applyCommittedTurn([validPrefix, transaction], {
      turnId: 'stale-story-turn',
    }),
  ).toThrow(expect.objectContaining({ code: 'transaction.stale' }));
  expect(session.getDocument()).toBe(document);
  expect(session.version()).toEqual(version);
  expect(listener).not.toHaveBeenCalled();
  expect(session.getCheckpoints()).toEqual([]);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(baseline);
});

it('rejects a replay that would orphan a scene added after its source baseline', () => {
  const session = createModelSession({ document: createCatalogModel() });
  const { document: baseline } = session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [createPublisher] } },
  });
  const { transaction } = prepareCommittedTransaction(
    baseline,
    {
      baseline,
      operator: 'upsert_stories',
      rationale: '删除未使用的故事',
      command: {
        operator: 'upsert_stories',
        input: {
          storySources: {
            remove: [{ type: createPublisher.type, id: createPublisher.id }],
          },
        },
      },
    },
    'agent',
  );
  expect(transaction).not.toBeNull();
  const linked: Story = {
    ...record,
    scenes: [
      {
        id: 'draft',
        title: '新建草稿',
        steps: [
          {
            kind: 'reference',
            id: 'draft',
            storyRef: createPublisher.id,
            bindings: {},
          },
        ],
      },
    ],
  };
  const { document } = session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [linked] } },
  });
  const version = session.version();
  expect(() => session.applyCommittedTransaction(transaction!)).toThrow(
    expect.objectContaining({ code: 'transaction.stale' }),
  );
  expect(session.getDocument()).toBe(document);
  expect(session.version()).toEqual(version);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(baseline);
});

it('edits the composition owner once and preserves its authored scenes across undo', () => {
  const session = createModelSession({
    document: createRehearsablePaymentModel(),
  });
  const { document: before } = session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [record] } },
  });
  const { document, transaction } = session.dispatch({
    operator: 'upsert_stories',
    input: {
      storySources: {
        upsert: [
          {
            ...record,
            title: '筹备付款',
            description: '付款说明',
            composition: {
              rootStoryRef: 'payment',
              roleBindings: [],
              prerequisiteBindings: [],
            },
          },
        ],
      },
    },
  });
  expect(transaction).toMatchObject({
    affectedIds: [record.id],
    createdIds: [],
  });
  expect(authoredStories(document).find((s) => s.id === record.id)).toEqual({
    ...record,
    title: '筹备付款',
    description: '付款说明',
    composition: {
      rootStoryRef: 'payment',
      roleBindings: [],
      prerequisiteBindings: [],
    },
  });
  const preview = previewFlowRename(document, {
    source: { kind: 'story', id: record.id },
    mode: 'id',
    newId: 'payment-record',
  });
  expect(preview.changes).toEqual([
    {
      path: `/stories/${document.stories.findIndex((s) => s.id === record.id)}/id`,
      before: record.id,
      after: 'payment-record',
    },
  ]);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(before);
  expect(session.redo()).toBe(true);
  expect(session.getDocument()).toBe(document);
});

it('requires an explicit edit before recycling the root of an authored composition', () => {
  const session = createModelSession({
    document: createRehearsablePaymentModel(),
  });
  const assembled: Story = {
    ...record,
    composition: { rootStoryRef: 'payment' },
  };
  const { document } = session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [assembled] } },
  });
  expect(() =>
    session.dispatch({
      operator: 'delete_stories',
      input: { storyIds: ['payment'], cascade: true, deleteCompositions: true },
    }),
  ).toThrow(/publish-record/);
  expect(session.getDocument()).toBe(document);
  expect(authoredStories(document)).toContainEqual(assembled);
});

it('migrates qualified aggregate parents and targets without changing local step IDs', () => {
  const session = createModelSession({ document: createCatalogModel() });
  const [publish] = authoredStories(session.getDocument());
  const [root, child, release] = publish.scenes[0].steps;
  if (
    child.kind !== 'operation' ||
    child.operation.action !== 'create' ||
    !('parentRef' in child) ||
    release.kind !== 'operation' ||
    release.operation.action !== 'update' ||
    !('targetRef' in release) ||
    !('values' in release)
  )
    throw new Error('Expected aggregate create and update steps');
  child.parentRef = `${publish.id}#new`;
  release.targetRef = `${publish.id}#new`;
  release.uses = { chapter: `${publish.id}#add` };
  session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [publish] } },
  });
  const preview = previewFlowRename(session.getDocument(), {
    source: { kind: 'story', id: publish.id },
    mode: 'id',
    newId: 'publish-catalog',
  });
  const { document } = session.dispatch({
    operator: 'rename_flow',
    input: { rename: preview.rename, previewRevision: preview.previewRevision },
  });
  expect(document.stories).toMatchObject([
    {
      id: 'publish-catalog',
      scenes: [
        {
          steps: [
            { id: root!.id },
            { id: child.id, parentRef: 'publish-catalog#new' },
            {
              id: release.id,
              targetRef: 'publish-catalog#new',
              uses: { chapter: 'publish-catalog#add' },
            },
          ],
        },
      ],
    },
  ]);
});

it('tracks issue edits and migrates linked scenes when a mixed story is renamed', () => {
  const source = createPaymentSource();
  const sign = source.scenes[0]!.steps[0]!;
  if (sign.kind !== 'operation') throw new Error('Expected signing operation');
  const signedRef = `${source.id}#${sign.id}`;
  const { steps } = source.scenes[0];
  const request = steps[1]!;
  if (request.kind !== 'operation' || !('values' in request))
    throw new Error('Expected payment request');
  request.uses = { signed: signedRef };
  const read = {
    id: 'look-up',
    kind: 'operation',
    operation: { action: 'read', cardinality: 'one' },
    actorRef: sign.actorRef,
    activity: '查看已签署的采购合同。',
    objectRef: sign.objectRef,
    targetRef: signedRef,
    scope: 'own',
  } as const;
  steps.push(read);
  const aliasReader: Story = {
    type: 'story',
    id: 'read-through-alias',
    title: '通过固定别名查阅付款凭证',
    contextRef: source.contextRef,
    inputs: {},
    prerequisites: [{ storyId: source.id, alias: source.id }],
    scenes: [{ id: 'main', title: '通过固定别名查阅付款凭证', steps: [read] }],
  };
  const linked: Story = {
    ...record,
    composition: { rootStoryRef: source.id },
    scenes: [
      narrative,
      {
        id: 'payment',
        title: '采购付款',
        steps: [
          {
            id: 'payment',
            kind: 'reference',
            storyRef: source.id,
            bindings: {},
          },
        ],
      },
    ],
  };
  const session = createModelSession({ document: createProcurementModel() });
  session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [source, linked, aliasReader] } },
  });
  const edited = authoredStories(session.getDocument()).find(
    (story) => story.id === source.id,
  )!;
  edited.scenes[0]!.steps[0] = { ...sign, activity: '补充签署说明' };
  const { transaction } = session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [edited] } },
  });
  expect(transaction?.affectedIds).toEqual([source.id]);
  const baseline = session.getDocument();
  const preview = previewFlowRename(baseline, {
    source: { kind: 'story', id: source.id },
    mode: 'id',
    newId: 'payment-renamed',
  });
  const { document: renamed } = session.dispatch({
    operator: 'rename_flow',
    input: { rename: preview.rename, previewRevision: preview.previewRevision },
  });
  const renamedRef = `payment-renamed#${sign.id}`;
  expect(renamed.stories).toMatchObject([
    {
      id: 'payment-renamed',
      scenes: [
        {
          steps: [
            { id: sign.id, activity: '补充签署说明' },
            { id: request.id, uses: { signed: renamedRef } },
            { id: steps[2]!.id },
            { id: 'look-up', targetRef: renamedRef },
          ],
        },
      ],
    },
    {
      id: linked.id,
      scenes: [
        narrative,
        {
          id: 'payment',
          steps: [{ id: 'payment', storyRef: 'payment-renamed' }],
        },
      ],
    },
    {
      id: aliasReader.id,
      prerequisites: [{ storyId: 'payment-renamed', alias: source.id }],
      scenes: [{ steps: [{ targetRef: signedRef }] }],
    },
  ]);
  expect(renamed.stories[1].composition).toEqual({
    rootStoryRef: 'payment-renamed',
  });
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(baseline);
});
