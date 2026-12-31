import { expect, it, vi } from 'vitest';
import { storyCompositions, storySources } from '@evidence/model-core';
import type { ChangePlan } from '@evidence/model-core/change-plan';
import {
  catalogIds,
  createCatalogModel,
  createPaymentStory,
  createProcurementModel,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import {
  createEmptyDomainModel,
  type BusinessStory,
  type DomainStory,
  type FulfillmentStory,
} from '@evidence/schema';
import { previewFlowRename } from '../operators/renameFlow.js';
import { prepareCommittedTransaction } from './transactions.js';
import { createModelSession } from './createModelSession.js';

const narrative = {
  id: 'decision',
  sectionId: 'decision',
  title: '决定出版',
  kind: 'narrative',
  text: '团队确认出版计划。',
} as const;
const business: BusinessStory = {
  type: 'business_story',
  id: 'publish-business',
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
    input: { storySources: { upsert: [business] } },
  };
  const { document, transaction } = writer.dispatch(command);
  expect(transaction).toMatchObject({
    affectedIds: [business.id],
    createdIds: [business.id],
  });
  expect(storySources(document)).toEqual({
    businessStories: [business],
    domainStories: [],
    fulfillmentStories: [],
  });
  expect(document.stories).toEqual([]);
  expect(document.readStories).toEqual([]);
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

const { context, publisher, ops, admin } = catalogIds;
const createPublisher: DomainStory = {
  type: 'domain_story',
  id: 'create-publisher',
  title: '新建出版社',
  contextRef: context,
  rootEntityRef: publisher,
  inputs: {},
  steps: [
    {
      id: 'draft',
      operation: 'create',
      entityRef: publisher,
      actorRef: ops,
      activity: '新建出版社草稿。',
      values: { status: 'draft' },
    },
  ],
};
const editPublisher: DomainStory = {
  type: 'domain_story',
  id: 'edit-publisher',
  title: '更新出版社',
  contextRef: context,
  rootEntityRef: publisher,
  inputs: { publisher },
  steps: [
    {
      id: 'update',
      operation: 'update',
      entityRef: publisher,
      actorRef: admin,
      activity: '更新出版社出版状态。',
      targetRef: 'input.publisher',
      values: { status: 'draft' },
    },
  ],
};

function paymentSource(): FulfillmentStory {
  const { id, title, primaryContextRef, steps } = createPaymentStory();
  return {
    id,
    title,
    type: 'fulfillment_story',
    contextRef: primaryContextRef,
    inputs: {},
    steps: steps.map(({ workObjectRef, ...step }) => ({
      ...step,
      operation: 'issue',
      evidenceRef: workObjectRef,
    })),
  };
}

it('stages all three story classes together and blocks broken scene references without changing history', () => {
  const document = createCatalogModel();
  const procurement = createProcurementModel();
  document.entities.push(...procurement.entities);
  document.relationships.push(...procurement.relationships);
  document.rules.push(...procurement.rules);
  document.manifest.entryContextRefs.push(
    ...procurement.manifest.entryContextRefs,
  );
  const session = createModelSession({ document });
  const payment = paymentSource();
  const edit = {
    id: 'edit',
    sectionId: 'edit',
    title: '修改第二份草稿',
    kind: 'domain',
    storyRef: editPublisher.id,
    bindings: { publisher: 'second#draft' },
  } as const;
  const second = {
    id: 'second',
    sectionId: 'drafts',
    title: '建立草稿',
    kind: 'domain',
    storyRef: createPublisher.id,
    bindings: {},
  } as const;
  const linked: BusinessStory = {
    ...business,
    scenes: [
      narrative,
      { ...second, id: 'first' },
      second,
      edit,
      {
        id: 'payment',
        sectionId: 'payment',
        title: '付款',
        kind: 'fulfillment',
        storyRef: payment.id,
        bindings: {},
      },
    ],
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
  expect(storySources(linkedDocument).businessStories).toContainEqual(linked);
  const version = session.version();
  const listener = vi.fn();
  session.subscribe(listener);

  // The first scene produces an identically named step, but it is a different instance.
  expect(() =>
    session.dispatch({
      operator: 'upsert_stories',
      input: {
        storySources: {
          upsert: [
            {
              ...linked,
              scenes: linked.scenes.filter(({ id }) => id !== second.id),
            },
          ],
        },
        stories: [
          {
            kind: 'fulfillment',
            storyId: payment.id,
            steps: { upsert: [{ id: 'sign', activity: '不应保存' }] },
          },
        ],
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

  const repaired: BusinessStory = {
    ...linked,
    scenes: linked.scenes
      .filter(
        (scene) =>
          scene.kind !== 'domain' || scene.storyRef !== createPublisher.id,
      )
      .map((scene) =>
        scene.id === edit.id
          ? { ...edit, bindings: { publisher: 'input.publisher' } }
          : scene,
      ),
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
  const sources = storySources(repairedDocument);
  expect(sources.domainStories.map(({ id }) => id)).not.toContain(
    createPublisher.id,
  );
  expect(sources.businessStories).toContainEqual(repaired);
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
        command: { op: 'edit_story_sources', upsert: [business] },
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
          storySources: { upsert: [{ ...business, id: 'external-record' }] },
        },
      },
    },
    'mcp',
  );
  if (!transaction) throw new Error('Expected an external transaction');
  const { document } = session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [business] } },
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
  const linked: BusinessStory = {
    ...business,
    scenes: [
      {
        kind: 'domain',
        id: 'draft',
        sectionId: 'draft',
        title: '新建草稿',
        storyRef: createPublisher.id,
        bindings: {},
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

it('edits the assembly owner once and preserves its authored scenes across undo', () => {
  const session = createModelSession({
    document: createRehearsablePaymentModel(),
  });
  const { document: before } = session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [business] } },
  });
  const { document, transaction } = session.dispatch({
    operator: 'upsert_stories',
    input: {
      journeys: [
        {
          type: 'journey',
          id: business.id,
          title: '筹备付款',
          rootStoryId: 'payment',
          roleBindings: [],
          prerequisiteBindings: [],
        },
      ],
      descriptions: [
        { type: 'journey', id: business.id, description: '付款说明' },
      ],
    },
  });
  expect(transaction).toMatchObject({
    affectedIds: [business.id],
    createdIds: [],
  });
  expect(document.businessStories).toEqual([
    {
      ...business,
      title: '筹备付款',
      description: '付款说明',
      assembly: {
        rootStoryRef: 'payment',
        roleBindings: [],
        prerequisiteBindings: [],
      },
    },
  ]);
  const preview = previewFlowRename(document, {
    source: { kind: 'journey', id: business.id },
    mode: 'id',
    newId: 'payment-business',
  });
  expect(preview.changes).toEqual([
    {
      path: '/businessStories/0/id',
      before: business.id,
      after: 'payment-business',
    },
  ]);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(before);
  expect(session.redo()).toBe(true);
  expect(session.getDocument()).toBe(document);
});

it('requires an explicit edit before recycling the root of an authored business assembly', () => {
  const session = createModelSession({
    document: createRehearsablePaymentModel(),
  });
  const assembled: BusinessStory = {
    ...business,
    assembly: { rootStoryRef: 'payment' },
  };
  const { document } = session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [assembled] } },
  });
  expect(() =>
    session.dispatch({
      operator: 'delete_stories',
      input: { storyIds: ['payment'], cascade: true, deleteJourneys: true },
    }),
  ).toThrow(/publish-business/);
  expect(session.getDocument()).toBe(document);
  expect(storySources(document).businessStories).toContainEqual(assembled);
});

it('migrates qualified aggregate parents and targets without changing local step IDs', () => {
  const session = createModelSession({ document: createCatalogModel() });
  const publish = storySources(session.getDocument()).domainStories[0]!;
  const [root, child, release] = publish.steps;
  if (child?.operation !== 'create' || release?.operation !== 'update')
    throw new Error('Expected aggregate create and update steps');
  child.parentRef = `${publish.id}#new`;
  release.targetRef = `${publish.id}#new`;
  release.uses = { chapter: `${publish.id}#add` };
  session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [publish] } },
  });
  const preview = previewFlowRename(session.getDocument(), {
    source: { kind: 'domain_story', id: publish.id },
    mode: 'id',
    newId: 'publish-catalog',
  });
  const { document } = session.dispatch({
    operator: 'rename_flow',
    input: { rename: preview.rename, previewRevision: preview.previewRevision },
  });
  expect(storySources(document).domainStories).toMatchObject([
    {
      id: 'publish-catalog',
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
  ]);
});

it('tracks issue edits and migrates linked scenes when a mixed fulfillment story is renamed', () => {
  const source = paymentSource();
  const payment = createPaymentStory();
  const sign = payment.steps[0]!;
  const signedRef = `${source.id}#${sign.id}`;
  const request = source.steps[1]!;
  if (request.operation !== 'issue')
    throw new Error('Expected payment request');
  request.uses = { signed: signedRef };
  const read = {
    id: 'look-up',
    operation: 'read',
    actorRef: sign.actorRef,
    activity: '查看已签署的采购合同。',
    evidenceRef: sign.workObjectRef,
    targetRef: signedRef,
    scope: 'own',
  } as const;
  source.steps.push(read);
  const aliasReader: FulfillmentStory = {
    type: 'fulfillment_story',
    id: 'read-through-alias',
    title: '通过固定别名查阅付款凭证',
    contextRef: source.contextRef,
    inputs: {},
    prerequisites: [{ storyId: source.id, alias: source.id }],
    steps: [read],
  };
  const linked: BusinessStory = {
    ...business,
    assembly: { rootStoryRef: source.id },
    scenes: [
      narrative,
      {
        id: 'payment',
        sectionId: 'payment',
        kind: 'fulfillment',
        title: '采购付款',
        storyRef: source.id,
        bindings: {},
      },
    ],
  };
  const session = createModelSession({ document: createProcurementModel() });
  session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [source, linked, aliasReader] } },
  });
  const { transaction } = session.dispatch({
    operator: 'upsert_stories',
    input: {
      stories: [
        {
          kind: 'fulfillment',
          storyId: payment.id,
          steps: { upsert: [{ id: sign.id, activity: '补充签署说明' }] },
        },
      ],
    },
  });
  expect(transaction?.affectedIds).toEqual([payment.id]);
  const baseline = session.getDocument();
  const preview = previewFlowRename(baseline, {
    source: { kind: 'story', id: payment.id },
    mode: 'id',
    newId: 'payment-renamed',
  });
  const { document: renamed } = session.dispatch({
    operator: 'rename_flow',
    input: { rename: preview.rename, previewRevision: preview.previewRevision },
  });
  const set = storySources(renamed);
  expect(set.fulfillmentStories).toMatchObject([
    {
      id: 'payment-renamed',
      steps: [
        { id: sign.id, activity: '补充签署说明' },
        { id: request.id, uses: { signed: `payment-renamed#${sign.id}` } },
        { id: source.steps[2]!.id },
        { id: 'look-up', targetRef: `payment-renamed#${sign.id}` },
      ],
    },
    {
      id: aliasReader.id,
      prerequisites: [{ storyId: 'payment-renamed', alias: payment.id }],
      steps: [{ targetRef: signedRef }],
    },
  ]);
  expect(set.businessStories[0]?.assembly).toEqual({
    rootStoryRef: 'payment-renamed',
  });
  expect(set.businessStories[0]?.scenes[1]).toMatchObject({
    id: 'payment',
    storyRef: 'payment-renamed',
  });
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(baseline);
});
