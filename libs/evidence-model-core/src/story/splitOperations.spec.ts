import {
  StoryCatalogSchema,
  type OperationStep,
  type Story,
  type StoryContent,
} from '@evidence/schema';
import { describe, expect, it } from 'vitest';
import { catalogIds, createCatalogModel } from '../testing/aggregateFixture.js';
import { createProcurementModel } from '../testing/modelFixture.js';
import { splitOperations } from '../testing/splitOperations.js';

const { publisher, chapter, context, admin } = catalogIds;
const { entities, relationships } = createCatalogModel();
const draft = {
  kind: 'operation',
  id: 'draft',
  activity: '登记出版社',
  actorRef: admin,
  objectRef: publisher,
  operation: { action: 'create' },
} as const;
const publish = {
  ...draft,
  id: 'publish',
  activity: '发布',
  targetRef: 'draft',
  operation: { action: 'update', mode: 'full' },
  values: { status: 'published' },
} as const;
const note = {
  kind: 'narrative',
  id: 'review',
  text: '编辑确认了稿件。',
} as const;

function story(...steps: StoryContent[]): Story {
  return {
    id: 'book',
    type: 'story',
    title: '出版',
    inputs: {},
    scenes: [{ id: 'catalog', title: '编目', steps }],
  };
}

describe('splitting inline operations', () => {
  it('infers the common aggregate without replacing an already owned leaf', () => {
    const source = story(
      draft,
      { ...draft, id: 'chapter', objectRef: chapter, parentRef: 'draft' },
      publish,
    );
    const owned = { ...source, contextRef: context, rootEntityRef: publisher };
    expect(splitOperations([source], entities, relationships)).toStrictEqual([
      owned,
    ]);
    expect(splitOperations([owned], entities, relationships)[0]).toBe(owned);
  });

  it('splits an operation-only scene when a second domain owns the next step', () => {
    const source = story(draft, {
      ...draft,
      id: 'rights',
      objectRef: 'license',
      contextRef: 'access',
      rootEntityRef: 'license',
      uses: { publisher: 'draft' },
    });
    const [wrapper, first, second] = splitOperations(
      [source],
      entities,
      relationships,
    );
    expect(first).toMatchObject({
      contextRef: context,
      rootEntityRef: publisher,
    });
    expect(second).toMatchObject({
      contextRef: 'access',
      rootEntityRef: 'license',
      inputs: { draft: publisher },
    });
    expect(wrapper!.scenes[0]!.steps[1]).toMatchObject({
      kind: 'reference',
      storyRef: second!.id,
      bindings: { draft: 'draft#draft' },
    });
  });

  it('preserves prose and binds typed outputs across aggregate, query and evidence calls', () => {
    const procurement = createProcurementModel();
    const contract = procurement.entities.find(
      (node) => node.category === 'evidence' && node.kind === 'contract',
    )!;
    const source = story(
      draft,
      note,
      { ...publish, targetRef: 'book#draft' },
      { ...draft, id: 'chapter', objectRef: chapter, parentRef: 'publish' },
      {
        ...draft,
        id: 'read',
        objectRef: chapter,
        targetRef: 'chapter',
        operation: { action: 'read', cardinality: 'one' },
        scope: 'authorized',
        entitlementRef: 'input.draft',
        queryParams: { locale: 'zh' },
      },
      {
        ...draft,
        id: 'sign_order',
        objectRef: contract.id,
        basedOn: ['draft', 'input.draft'],
        uses: { manuscript: 'read' },
        pathParameters: { parent: { stepRef: 'draft', jsonpath: '$.id' } },
      },
    );
    source.inputs = { draft: chapter };
    const reserved = { ...story(note), id: 'book.inline-sign-order' };
    const before = structuredClone(source);
    const nodes = [...entities, ...procurement.entities];
    const result = splitOperations([source, reserved], nodes, relationships);
    const [wrapper, , create, update, child, read, sign] = result;
    expect(source).toStrictEqual(before);
    StoryCatalogSchema.parse(result);
    expect(wrapper!.scenes[0]!.steps).toEqual([
      { kind: 'reference', id: 'draft', storyRef: create!.id, bindings: {} },
      note,
      {
        kind: 'reference',
        id: 'publish',
        storyRef: update!.id,
        bindings: { draft: 'draft#draft' },
      },
      {
        kind: 'reference',
        id: 'chapter',
        storyRef: child!.id,
        bindings: { publish: 'publish#publish' },
      },
      {
        kind: 'reference',
        id: 'read',
        storyRef: read!.id,
        bindings: { chapter: 'chapter#chapter', draft: 'input.draft' },
      },
      {
        kind: 'reference',
        id: 'sign_order',
        storyRef: sign!.id,
        bindings: {
          draft: 'draft#draft',
          'draft-2': 'input.draft',
          read: 'read#read',
        },
      },
    ]);
    expect(update).toMatchObject({
      contextRef: context,
      rootEntityRef: publisher,
      inputs: { draft: publisher },
      scenes: [{ steps: [{ ...publish, targetRef: 'input.draft' }] }],
    });
    expect(child).toMatchObject({
      rootEntityRef: publisher,
      scenes: [{ steps: [{ parentRef: 'input.publish' }] }],
    });
    expect(read).toMatchObject({
      inputs: { chapter, draft: chapter },
      scenes: [
        {
          steps: [
            {
              targetRef: 'input.chapter',
              entitlementRef: 'input.draft',
              queryParams: { locale: 'zh' },
            },
          ],
        },
      ],
    });
    expect(sign!.id).not.toBe(reserved.id);
    expect(sign).not.toHaveProperty('rootEntityRef');
    expect(sign).toMatchObject({
      inputs: { draft: publisher, 'draft-2': chapter, read: chapter },
      scenes: [
        {
          steps: [
            {
              basedOn: ['input.draft', 'input.draft-2'],
              uses: { manuscript: 'input.read' },
              pathParameters: {
                parent: { stepRef: 'input.draft', jsonpath: '$.id' },
              },
            },
          ],
        },
      ],
    });
    expect(
      splitOperations([source, reserved], nodes, relationships),
    ).toStrictEqual(result);
  });

  it('keeps scene and call aliases when inline and referenced operations consume each other', () => {
    const editor = {
      ...story({ ...publish, targetRef: 'input.book' }),
      id: 'editor',
      inputs: { book: publisher },
    };
    const source = story(draft);
    source.scenes.push({
      id: 'editing',
      title: '校对',
      steps: [
        {
          kind: 'reference',
          id: 'edit',
          storyRef: editor.id,
          bindings: { book: 'draft' },
        },
        { ...publish, id: 'finish', targetRef: 'edit#publish' },
      ],
    });
    const [wrapper, , , finish] = splitOperations(
      [source, editor],
      entities,
      relationships,
    );
    expect(wrapper!.scenes[1]).toMatchObject({
      id: 'editing',
      steps: [
        { id: 'edit', bindings: { book: 'draft#draft' } },
        { id: 'finish', bindings: { publish: 'edit#publish' } },
      ],
    });
    expect(finish!.inputs).toEqual({ publish: publisher });
  });

  it('reports the authored call location when splitting fails before flattening', () => {
    const editor = {
      ...story({ ...publish, targetRef: 'input.book' }),
      id: 'editor',
      inputs: { book: publisher },
    };
    const source = story(draft, {
      kind: 'reference',
      id: 'edit',
      storyRef: editor.id,
      bindings: { book: 'missing' },
    });
    expect(() =>
      splitOperations([editor, source], entities, relationships),
    ).toThrow(
      expect.objectContaining({
        ownerId: 'book',
        path: ['stories', 1, 'scenes', 0, 'steps', 1, 'bindings', 'book'],
      }),
    );
  });

  it('does not accept a symbolic target as a linked model operation', () => {
    const source = story(note, {
      ...draft,
      objectRef: 'absent',
      contextRef: context,
    });
    const nodes = new Map(entities.map((node) => [node.id, node]));
    expect(() =>
      splitOperations([source], entities, relationships, nodes),
    ).toThrow(
      expect.objectContaining({
        ownerId: 'book',
        path: ['stories', 0, 'scenes', 0, 'steps', 1, 'objectRef'],
      }),
    );
  });

  it('points a forbidden update of issued evidence at its original operation', () => {
    const model = createProcurementModel();
    const contract = model.entities.find(
      ({ category, kind }) => category === 'evidence' && kind === 'contract',
    )!;
    const source = story(note, { ...publish, objectRef: contract.id });
    expect(() =>
      splitOperations([source], model.entities, model.relationships),
    ).toThrow(
      expect.objectContaining({
        ownerId: 'book',
        path: ['stories', 0, 'scenes', 0, 'steps', 1, 'operation'],
        message: expect.stringMatching(
          /book#publish: Cannot update .*evidence/,
        ),
      }),
    );
  });

  it('rejects incompatible context and aggregate claims', () => {
    for (const step of [
      { ...draft, contextRef: 'other' },
      { ...draft, rootEntityRef: chapter },
    ]) {
      expect(() =>
        splitOperations([story(step)], entities, relationships),
      ).toThrow(/book#draft/);
    }
  });

  it('rejects missing, future, rejected, collection, deleted and wrong-type targets', () => {
    const list: OperationStep = {
      ...draft,
      operation: { action: 'read', cardinality: 'many' },
      scope: 'public',
    };
    const remove: OperationStep = {
      ...draft,
      id: 'remove',
      operation: { action: 'delete' },
      targetRef: 'draft',
    };
    for (const invalid of [
      story(note, publish),
      story(note, publish, draft),
      story(note, { ...draft, expect: { '$.status': 409 } }, publish),
      story(note, list, publish),
      story(note, draft, remove, publish),
      story(note, { ...draft, objectRef: chapter }, publish),
    ]) {
      expect(() => splitOperations([invalid], entities, relationships)).toThrow(
        /book#publish.*draft/,
      );
    }
  });
});
