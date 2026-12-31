import { StorySetSchema, type StorySet } from '@evidence/schema';
import { describe, expect, it } from 'vitest';
import { xiqiao } from '../../../evidence-schema/tests/story-design/xiqiao.js';
import {
  compileBusinessStory,
  executeBusinessStory,
  executeBusinessStorySync,
  executeSystemStorySceneSync,
} from './businessStoryPlan.js';
import {
  type BusinessStoryInstance,
  type BusinessStoryRejection,
  type BusinessStoryStepContext,
  type BusinessStoryStepResult,
  type BusinessStorySyncHandler,
} from './executeStoryRows.js';

const instance = (type: string, id: string): BusinessStoryInstance => ({
  id,
  type,
});

const xiqiaoInputs = {
  reader: instance('reader', 'lin'),
  column: instance('column', 'selected-column'),
  trial: instance('article', 'free-article'),
  paid: instance('article', 'paid-article'),
};

const succeed: BusinessStorySyncHandler = ({ scene, step, target }) => {
  const type = 'entityRef' in step ? step.entityRef : step.evidenceRef;
  if (step.operation === 'list') return [];
  if (step.operation === 'delete') return undefined;
  return {
    id: target?.id ?? `${scene.id}/${step.id}`,
    type,
    data: { observedAt: `${scene.id}#${step.id}` },
  };
};

const fact = (context: BusinessStoryStepContext) =>
  `${context.scene.id}#${context.step.id}`;

describe('business story orchestration', () => {
  it('executes all Xiqiao steps in alternating scene order, passing observed outcomes between systems', async () => {
    const set = StorySetSchema.parse(xiqiao);
    const contexts = new Map<string, BusinessStoryStepContext>();
    const created = new Map<string, BusinessStoryStepResult['result']>();
    const execution = await executeBusinessStory(
      set,
      'subscribe-and-read',
      xiqiaoInputs,
      async (context) => {
        await Promise.resolve();
        const key = fact(context);
        contexts.set(key, context);
        const result = succeed(context);
        created.set(key, result);
        return result;
      },
    );
    expect(execution.plan.scenes.map(({ kind }) => kind)).toEqual([
      'domain',
      'narrative',
      'fulfillment',
      'domain',
      'fulfillment',
      'domain',
    ]);
    expect([...contexts.keys()]).toEqual([
      'browse#columns',
      'browse#intro',
      'browse#catalog',
      'browse#trial',
      'purchase#subscribe',
      'purchase#bill',
      'purchase#paid',
      'purchase#request',
      'purchase#order',
      'grant#grant',
      'confirm#receipt',
      'reading#full',
    ]);
    expect(contexts.get('browse#catalog')?.parent).toMatchObject({
      id: xiqiaoInputs.column.id,
      data: { observedAt: 'browse#intro' },
    });
    expect(contexts.get('browse#trial')?.target).toBe(xiqiaoInputs.trial);
    expect(contexts.get('purchase#subscribe')?.uses?.reader).toBe(
      xiqiaoInputs.reader,
    );
    expect(contexts.get('purchase#bill')?.basedOn?.[0]).toBe(
      created.get('purchase#subscribe'),
    );
    expect(contexts.get('purchase#paid')?.basedOn?.[0]).toBe(
      created.get('purchase#bill'),
    );
    expect(contexts.get('purchase#request')?.basedOn?.[0]).toBe(
      created.get('purchase#paid'),
    );
    expect(contexts.get('purchase#order')?.target).toBe(
      created.get('purchase#subscribe'),
    );
    expect(contexts.get('grant#grant')?.uses).toMatchObject({
      payment: created.get('purchase#paid'),
      request: created.get('purchase#request'),
    });
    expect(contexts.get('confirm#receipt')?.basedOn?.[0]).toBe(
      created.get('purchase#request'),
    );
    expect(contexts.get('confirm#receipt')?.uses?.right).toBe(
      created.get('grant#grant'),
    );
    expect(contexts.get('reading#full')?.target).toBe(xiqiaoInputs.paid);
    expect(contexts.get('reading#full')?.entitlement).toBe(
      created.get('grant#grant'),
    );
    expect(execution.results.at(-1)?.result).toBe(created.get('reading#full'));
  });

  it('shares standalone resolution with business execution for create and update', () => {
    const set = StorySetSchema.parse(xiqiao);
    const [scene] = compileBusinessStory(set, 'publish-column').scenes;
    if (scene?.kind !== 'domain') throw new Error('Expected publication scene');
    const steps: BusinessStoryStepContext[] = [];
    const results = executeSystemStorySceneSync(scene, {}, (context) => {
      steps.push(context);
      return succeed(context);
    });
    expect(steps[1]?.parent).toBe(results[0]?.result);
    expect(steps[2]?.target).toBe(results[0]?.result);
    expect(results[2]?.result).toMatchObject({
      id: 'publish/draft',
      data: { observedAt: 'publish#release' },
    });
  });

  it('stops after the actual async grant rejection without issuing a success receipt', async () => {
    const failure = new Error('payment was not confirmed');
    const calls: string[] = [];
    await expect(
      executeBusinessStory(
        StorySetSchema.parse(xiqiao),
        'subscribe-and-read',
        xiqiaoInputs,
        async (context) => {
          calls.push(fact(context));
          if (context.scene.id === 'grant') throw failure;
          return succeed(context);
        },
      ),
    ).rejects.toBe(failure);
    expect(calls.at(-1)).toBe('grant#grant');
    expect(calls).not.toContain('confirm#receipt');
    expect(calls).not.toContain('reading#full');
  });

  it('does not fabricate a grant output when the handler returns nothing', async () => {
    const calls: string[] = [];
    await expect(
      executeBusinessStory(
        StorySetSchema.parse(xiqiao),
        'subscribe-and-read',
        xiqiaoInputs,
        (context) => {
          calls.push(fact(context));
          return context.scene.id === 'grant' ? undefined : succeed(context);
        },
      ),
    ).rejects.toThrow(
      "grant#grant: expected a single 'reading-right' instance",
    );
    expect(calls.at(-1)).toBe('grant#grant');
  });

  it.each([
    ['article', 'browse#catalog', /earlier single-instance scene output/],
    [
      'right',
      'confirm#receipt',
      /has type delivery-receipt; expected reading-right/,
    ],
  ] as const)(
    'rejects invalid scene input %s bound to %s at compilation',
    (name, ref, message) => {
      const set = StorySetSchema.parse(xiqiao);
      const scene = set.businessStories[0]?.scenes.find(
        ({ id }) => id === 'reading',
      );
      if (scene?.kind !== 'domain') throw new Error('Expected reading scene');
      scene.bindings[name] = ref;
      expect(() => compileBusinessStory(set, 'subscribe-and-read')).toThrow(
        message,
      );
    },
  );

  it('does not accept a single instance as the result of a list operation', async () => {
    await expect(
      executeBusinessStory(
        StorySetSchema.parse(xiqiao),
        'subscribe-and-read',
        xiqiaoInputs,
        () => xiqiaoInputs.column,
      ),
    ).rejects.toThrow("browse#columns: expected a list of 'column' instances");
  });

  it('does not allow a downstream scene to bind an expected rejection', () => {
    const set = StorySetSchema.parse(xiqiao);
    const purchase = set.fulfillmentStories.find(
      ({ id }) => id === 'purchase',
    )!;
    purchase.steps.find(({ id }) => id === 'request')!.expect = {
      '$.status': 403,
    };
    expect(() => compileBusinessStory(set, 'subscribe-and-read')).toThrow(
      /purchase#request must reference a business input or an earlier single-instance scene output/,
    );
  });

  it('does not execute a branch suffix as if it were the entire path', () => {
    const set = StorySetSchema.parse(xiqiao);
    const branch = set.fulfillmentStories.find(({ id }) => id === 'confirm')!;
    branch.kind = 'breach_branch';
    branch.forkedFrom = { storyId: 'purchase', stepId: 'request' };
    expect(() => compileBusinessStory(set, 'subscribe-and-read')).toThrow(
      "Story 'confirm' requires model-backed lineage resolution",
    );
  });

  it('does not execute ordinary prose, including an entirely narrative recorded story', async () => {
    const set: StorySet = {
      businessStories: [
        {
          type: 'business_story',
          id: 'plain',
          title: 'A conversation',
          provenance: 'record',
          inputs: {},
          scenes: [
            {
              id: 'spoken',
              sectionId: 'start',
              kind: 'narrative',
              title: 'Conversation',
              text: 'They agreed to revisit the idea.',
            },
          ],
        },
      ],
      domainStories: [],
      fulfillmentStories: [],
    };
    const execution = await executeBusinessStory(set, 'plain', {}, () => {
      throw new Error('Narration invoked a handler');
    });
    expect(execution.results).toEqual([]);
    expect(execution.plan.scenes).toEqual(set.businessStories[0]?.scenes);
  });
});

function aliases(): StorySet {
  const target = {
    actorRef: 'owner',
    entityRef: 'entry',
    targetRef: 'input.entry',
  };
  const template = {
    type: 'domain_story' as const,
    contextRef: 'catalog',
    rootEntityRef: 'entry',
    inputs: { entry: 'entry' },
  };
  const scene = (
    id: string,
    title: string,
    storyRef: string,
    entry: string,
  ) => ({
    id,
    title,
    sectionId: id,
    kind: 'domain' as const,
    storyRef,
    bindings: { entry },
  });
  return {
    domainStories: [
      {
        ...template,
        id: 'capture',
        title: 'Capture entry',
        steps: [
          {
            ...target,
            id: 'item',
            operation: 'read',
            activity: 'Read entry',
            scope: 'own',
          },
        ],
      },
      {
        ...template,
        id: 'discard',
        title: 'Discard entry',
        steps: [
          {
            ...target,
            id: 'remove',
            operation: 'delete',
            activity: 'Delete entry',
          },
        ],
      },
    ],
    fulfillmentStories: [],
    businessStories: [
      {
        type: 'business_story',
        id: 'review',
        title: 'Review entries',
        provenance: 'simulation',
        inputs: { first: 'entry', second: 'entry' },
        scenes: [
          scene('left', 'Inspect the first entry', 'capture', 'input.first'),
          scene('right', 'Inspect the second entry', 'capture', 'input.second'),
          scene('remove', 'Remove the first entry', 'discard', 'left#item'),
          scene('check', 'Check the remaining entry', 'capture', 'right#item'),
        ],
      },
    ],
  };
}

function descendants(): StorySet {
  const set = aliases();
  const business = set.businessStories[0]!;
  const capture = set.domainStories[0]!;
  const remove = business.scenes[2];
  const check = business.scenes[3];
  if (remove?.kind !== 'domain' || check?.kind !== 'domain')
    throw new Error('Expected remove and check scenes');
  remove.bindings.entry = 'input.second';
  check.bindings.entry = 'left#grandchild';
  business.scenes.splice(1, 1);
  set.domainStories.push({
    ...capture,
    id: 'create-tree',
    steps: [
      {
        id: 'child',
        actorRef: 'owner',
        entityRef: 'entry',
        operation: 'create',
        activity: 'Create the child',
        parentRef: 'input.entry',
      },
      {
        id: 'grandchild',
        actorRef: 'owner',
        entityRef: 'entry',
        operation: 'create',
        activity: 'Create the grandchild',
        parentRef: 'child',
      },
    ],
  });
  const left = business.scenes[0];
  if (left?.kind !== 'domain') throw new Error('Expected left scene');
  left.storyRef = 'create-tree';
  return set;
}

describe('single-instance references', () => {
  it('isolates identical step IDs in repeated templates and keeps the remaining entry live', () => {
    const seen: (string | undefined)[] = [];
    const run = executeBusinessStorySync(
      aliases(),
      'review',
      { first: instance('entry', 'one'), second: instance('entry', 'two') },
      (context) => {
        seen.push(context.target?.id);
        return succeed(context);
      },
    );
    expect(seen).toEqual(['one', 'two', 'one', 'two']);
    expect(run.results[2]).toEqual({
      sceneId: 'remove',
      stepId: 'remove',
      result: undefined,
    });
  });

  it('rejects later references to a deleted alias at compile time', () => {
    const set = aliases();
    const check = set.businessStories[0]?.scenes[3];
    if (check?.kind !== 'domain') throw new Error('Expected check scene');
    check.bindings.entry = 'input.first';
    expect(() => compileBusinessStory(set, 'review')).toThrow(
      /input.first refers to a deleted instance/,
    );
  });

  it('invalidates distinct business inputs and earlier output aliases of the same runtime instance', () => {
    const calls: string[] = [];
    expect(() =>
      executeBusinessStorySync(
        aliases(),
        'review',
        { first: instance('entry', 'one'), second: instance('entry', 'one') },
        (context) => {
          calls.push(fact(context));
          return succeed(context);
        },
      ),
    ).toThrow(
      /check binding 'entry': 'right#item' refers to a deleted instance/,
    );
    expect(calls).toEqual(['left#item', 'right#item', 'remove#remove']);
  });

  it.each([
    ['canonical_detail', 'receipt', 'receipt'],
    ['async_poll_result', 'entry', undefined],
  ] as const)(
    'keeps the carrier separate from a %s navigation result',
    (readKind, resultType, halRel) => {
      const set = aliases();
      const business = set.businessStories[0]!;
      const capture = set.domainStories[0]!;
      business.scenes.length = 1;
      capture.steps = [
        {
          id: 'navigate',
          actorRef: 'owner',
          operation: 'read',
          entityRef: resultType,
          activity: 'Follow the link to the result',
          scope: 'own',
          readKind,
          halRel,
          targetRef: 'input.entry',
        },
        {
          id: 'compare',
          actorRef: 'owner',
          operation: 'create',
          entityRef: 'entry',
          activity: 'Record the relation between the two objects',
          uses: { carrier: 'input.entry', result: 'navigate' },
        },
      ];
      const carrier = instance('entry', 'carrier');
      const linked = instance(resultType, 'linked');
      const seen: BusinessStoryStepContext[] = [];
      executeBusinessStorySync(
        set,
        'review',
        { first: carrier, second: carrier },
        (context) => {
          seen.push(context);
          return context.step.id === 'navigate'
            ? linked
            : instance('entry', 'comparison');
        },
      );
      expect(seen[0]?.target).toBe(carrier);
      expect(seen[1]?.uses?.carrier).toBe(carrier);
      expect(seen[1]?.uses?.result).toBe(linked);
    },
  );

  it('invalidates a grandchild when an independent input is a runtime alias for its deleted ancestor', () => {
    const set = descendants();
    const calls: string[] = [];
    expect(() =>
      executeBusinessStorySync(
        set,
        'review',
        { first: instance('entry', 'root'), second: instance('entry', 'root') },
        (context) => {
          calls.push(fact(context));
          return succeed(context);
        },
      ),
    ).toThrow(
      /check binding 'entry': 'left#grandchild' refers to a deleted instance/,
    );
    expect(calls).toEqual(['left#child', 'left#grandchild', 'remove#remove']);
  });

  it.each([
    [undefined, /remove#linked: instance 'left\/grandchild' was deleted/, [[]]],
    [
      'input.child',
      /remove#linked: 'input.child' refers to a deleted instance/,
      [],
    ],
  ] as const)(
    'keeps the grandchild invalid after deletion, even for a read with target %s',
    (targetRef, message, expectedExposed) => {
      const set = descendants();
      const business = set.businessStories[0]!;
      const discard = set.domainStories[1]!;
      const remove = business.scenes[1];
      if (remove?.kind !== 'domain') throw new Error('Expected remove scene');
      discard.inputs = { ...discard.inputs, child: 'entry' };
      remove.bindings.child = 'left#grandchild';
      business.scenes.length = 2;
      discard.steps.push({
        id: 'linked',
        actorRef: 'owner',
        entityRef: 'entry',
        operation: 'read',
        activity: 'Retrieve the entry',
        scope: 'own',
        readKind: 'canonical_detail',
        targetRef,
      });
      const exposed: string[][] = [];
      expect(() =>
        executeBusinessStorySync(
          set,
          'review',
          {
            first: instance('entry', 'root'),
            second: instance('entry', 'root'),
          },
          (context) => {
            if (context.step.id === 'linked') {
              exposed.push(Object.keys(context.inputs));
              return instance('entry', 'left/grandchild');
            }
            return succeed(context);
          },
        ),
      ).toThrow(message);
      expect(exposed).toEqual(expectedExposed);
    },
  );

  it('rejects registration of an ancestor as its own descendant without hanging', () => {
    const set = descendants();
    expect(() =>
      executeBusinessStorySync(
        set,
        'review',
        {
          first: instance('entry', 'root'),
          second: instance('entry', 'other'),
        },
        (context) =>
          context.step.id === 'grandchild'
            ? instance('entry', 'root')
            : succeed(context),
      ),
    ).toThrow(/left#grandchild: parent would create a cycle for 'root'/);
  });

  it('retains the instance after an observed and expected delete rejection', () => {
    const set = aliases();
    const discard = set.domainStories[1]!;
    discard.steps[0]!.expect = { '$.status': 403 };
    const observed: BusinessStoryRejection = {
      kind: 'rejection',
      status: 403,
      data: { reason: 'only an administrator may delete entries' },
    };
    const ids: (string | undefined)[] = [];
    const execution = executeBusinessStorySync(
      set,
      'review',
      { first: instance('entry', 'same'), second: instance('entry', 'same') },
      (context) => {
        ids.push(context.target?.id);
        return context.step.operation === 'delete'
          ? observed
          : succeed(context);
      },
    );
    expect(ids).toEqual(['same', 'same', 'same', 'same']);
    expect(execution.results[2]?.result).toBe(observed);
    expect(execution.results[3]?.result).toMatchObject({ id: 'same' });
  });

  it.each([
    [undefined, /expected observed rejection 403/],
    [
      { kind: 'rejection', status: 409 } as const,
      /observed rejection 409, expected 403/,
    ],
  ] as const)(
    'stops after an expected delete rejection without matching handler evidence (%j)',
    (result, message) => {
      const set = aliases();
      set.domainStories[1]!.steps[0]!.expect = { '$.status': 403 };
      const calls: string[] = [];
      expect(() =>
        executeBusinessStorySync(
          set,
          'review',
          { first: instance('entry', 'one'), second: instance('entry', 'two') },
          (context) => {
            calls.push(fact(context));
            return context.step.operation === 'delete'
              ? result
              : succeed(context);
          },
        ),
      ).toThrow(message);
      expect(calls).toEqual(['left#item', 'right#item', 'remove#remove']);
    },
  );

  it('refuses a successful instance when the operation was supposed to be rejected', async () => {
    const set = StorySetSchema.parse(xiqiao);
    const business = set.businessStories[0]!;
    business.scenes.length = 4;
    const grant = set.domainStories.find(({ id }) => id === 'grant')!;
    grant.steps[0]!.expect = { '$.status': 403 };
    await expect(
      executeBusinessStory(set, 'subscribe-and-read', xiqiaoInputs, succeed),
    ).rejects.toThrow('grant#grant: expected observed rejection 403');
  });

  it('stops on an observed rejection when success was expected', async () => {
    const calls: string[] = [];
    await expect(
      executeBusinessStory(
        StorySetSchema.parse(xiqiao),
        'subscribe-and-read',
        xiqiaoInputs,
        (context) => {
          calls.push(fact(context));
          return context.scene.id === 'grant'
            ? { kind: 'rejection', status: 403 }
            : succeed(context);
        },
      ),
    ).rejects.toThrow('grant#grant: unexpected rejection 403');
    expect(calls.at(-1)).toBe('grant#grant');
  });

  it('does not alias a read of one object to a handler result for a different object', () => {
    expect(() =>
      executeBusinessStorySync(
        aliases(),
        'review',
        { first: instance('entry', 'one'), second: instance('entry', 'two') },
        () => instance('entry', 'other'),
      ),
    ).toThrow(/left#item: returned 'other', expected target 'one'/);
  });
});
