import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  BusinessStorySchema,
  DomainStorySchema,
  FulfillmentStorySchema,
  StorySetSchema,
  type StorySet,
} from './contract.js';

type Business = StorySet['businessStories'][number];
type Domain = StorySet['domainStories'][number];
type Fulfillment = StorySet['fulfillmentStories'][number];

const action = { actorRef: 'operator', activity: 'Record the outcome' };
const draft = {
  ...action,
  id: 'draft',
  operation: 'create',
  entityRef: 'asset',
} as const;
const inspect = {
  ...action,
  id: 'inspect',
  operation: 'read',
  entityRef: 'asset',
  targetRef: 'draft',
  scope: 'authorized',
} as const;
const list = {
  ...action,
  id: 'catalog',
  operation: 'list',
  entityRef: 'asset',
  scope: 'public',
} as const;
const remove = {
  ...action,
  id: 'remove',
  operation: 'delete',
  entityRef: 'asset',
  targetRef: 'inspect',
} as const;
const certify: Fulfillment['steps'][number] = {
  ...action,
  id: 'certify',
  operation: 'issue',
  evidenceRef: 'certificate',
  basedOn: ['input.asset'],
};

const domain = (
  steps: Domain['steps'],
  inputs: Domain['inputs'] = {},
  id = 'inventory',
): Domain => ({
  id,
  type: 'domain_story',
  title: 'Manage assets',
  contextRef: 'warehouse',
  rootEntityRef: 'asset',
  inputs,
  steps,
});
const fulfillment: Fulfillment = {
  id: 'certification',
  type: 'fulfillment_story',
  title: 'Certify assets',
  contextRef: 'audit',
  inputs: { asset: 'asset' },
  steps: [certify],
};
const note = {
  id: 'note',
  sectionId: 'note',
  title: 'Decide',
  kind: 'narrative',
  text: 'The team decides to certify the asset.',
} as const;
const inventoryScene = (id: string) =>
  ({
    id,
    sectionId: id,
    title: 'Inventory',
    kind: 'domain',
    storyRef: 'inventory',
    bindings: {},
  }) as const;
const proof = (asset: string) =>
  ({
    id: 'proof',
    sectionId: 'proof',
    title: 'Certification',
    kind: 'fulfillment',
    storyRef: 'certification',
    bindings: { asset },
  }) as const;
const business = (
  scenes: Business['scenes'],
  inputs: Business['inputs'] = {},
): Business => ({
  id: 'asset-story',
  title: 'Certify an asset',
  type: 'business_story',
  provenance: 'simulation',
  inputs,
  scenes,
});
const set = (
  scenes: Business['scenes'],
  inputs?: Business['inputs'],
): StorySet => ({
  businessStories: [business(scenes, inputs)],
  domainStories: [domain([draft, inspect, list])],
  fulfillmentStories: [fulfillment],
});

function expectIssue(
  schema: z.ZodType,
  input: unknown,
  path: readonly (string | number)[],
  message?: string,
) {
  const result = schema.safeParse(input);
  expect(result.success ? [] : result.error.issues).toContainEqual(
    expect.objectContaining({
      path,
      ...(message && { message: expect.stringContaining(message) }),
    }),
  );
}

function expectBindingIssue(
  input: unknown,
  scene: number,
  key: string,
  message: string,
) {
  expectIssue(
    StorySetSchema,
    input,
    ['businessStories', 0, 'scenes', scene, 'bindings', key],
    message,
  );
}

describe('story design contract', () => {
  it('accepts purely narrative stories without linked systems or a verification claim', () => {
    const reported = { ...business([note]), provenance: 'record' };
    expect(
      StorySetSchema.parse({
        businessStories: [reported],
        domainStories: [],
        fulfillmentStories: [],
      }).businessStories,
    ).toEqual([reported]);
    expectIssue(BusinessStorySchema, { ...reported, provenance: 'verified' }, [
      'provenance',
    ]);
    expectIssue(BusinessStorySchema, business([{ ...note, text: ' ' }]), [
      'scenes',
      0,
      'text',
    ]);
  });

  it('keeps fulfillment evidence and domain operations separate', () => {
    expect(DomainStorySchema.safeParse(domain([draft])).success).toBe(true);
    expect(FulfillmentStorySchema.safeParse(fulfillment).success).toBe(true);
    expectIssue(DomainStorySchema, { ...domain([]), steps: [certify] }, [
      'steps',
      0,
      'operation',
    ]);
    expectIssue(FulfillmentStorySchema, { ...fulfillment, steps: [draft] }, [
      'steps',
      0,
      'operation',
    ]);
    expectIssue(
      DomainStorySchema,
      { ...domain([]), steps: [{ ...draft, basedOn: [] }] },
      ['steps', 0],
    );
    expectIssue(
      FulfillmentStorySchema,
      { ...fulfillment, steps: [{ ...certify, method: 'POST' }] },
      ['steps', 0],
    );
    expectIssue(
      DomainStorySchema,
      { ...domain([]), steps: [{ ...inspect, targetRef: undefined }] },
      ['steps', 0, 'targetRef'],
    );
  });

  it('lets domain steps consume fulfillment evidence as data but not operate on its type', () => {
    const scenes = [
      inventoryScene('assets'),
      proof('assets#draft'),
      {
        ...inventoryScene('consume'),
        storyRef: 'consume',
        bindings: { certificate: 'proof#certify' },
      },
    ];
    const scenario = (step: Domain['steps'][number]): StorySet => ({
      ...set(scenes),
      domainStories: [
        domain([draft]),
        domain([step], { certificate: 'certificate' }, 'consume'),
      ],
    });
    expect(
      StorySetSchema.safeParse(
        scenario({ ...draft, uses: { source: 'input.certificate' } }),
      ).success,
    ).toBe(true);

    const instance = { ...action, id: 'apply', entityRef: 'certificate' };
    const target = { ...instance, targetRef: 'input.certificate' };
    const steps = [
      { ...instance, operation: 'create' },
      { ...target, operation: 'read', scope: 'authorized' },
      { ...target, operation: 'update' },
      { ...target, operation: 'replace' },
      { ...target, operation: 'delete' },
    ] satisfies Domain['steps'];
    for (const step of steps) {
      expectIssue(
        StorySetSchema,
        scenario(step),
        ['domainStories', 1, 'steps', 0, 'entityRef'],
        'certificate is fulfillment evidence',
      );
    }
  });

  it('rejects fulfillment evidence as a domain root even when no domain step operates on it', () => {
    const scenario = {
      ...set([inventoryScene('assets'), proof('assets#draft')]),
      domainStories: [{ ...domain([draft]), rootEntityRef: 'certificate' }],
    };
    expectIssue(
      StorySetSchema,
      scenario,
      ['domainStories', 0, 'rootEntityRef'],
      'certificate is fulfillment evidence',
    );
  });

  it.each([
    {
      steps: [inspect, draft],
      index: 0,
      field: 'targetRef',
      message: 'earlier single-instance',
    },
    {
      steps: [list, { ...inspect, targetRef: list.id }],
      index: 1,
      field: 'targetRef',
      message: 'single-instance',
    },
    {
      steps: [draft, { ...inspect, entityRef: 'other' }],
      index: 1,
      field: 'targetRef',
      message: 'expected other',
    },
    {
      steps: [draft, { ...draft }],
      index: 1,
      field: 'id',
      message: 'Duplicate step alias',
    },
    {
      steps: [draft, { ...draft, id: 'child', parentRef: 'missing' }],
      index: 1,
      field: 'parentRef',
      message: 'earlier single-instance',
    },
  ])(
    'rejects invalid local $field references ($message)',
    ({ steps, index, field, message }) => {
      expectIssue(
        DomainStorySchema,
        domain(steps),
        ['steps', index, field],
        message,
      );
    },
  );

  it('resolves writes and explicit causes only against available local instances', () => {
    expectIssue(
      DomainStorySchema,
      domain([{ ...draft, uses: { source: 'input.absent' } }]),
      ['steps', 0, 'uses', 'source'],
      'reference an input',
    );
    expectIssue(
      FulfillmentStorySchema,
      {
        ...fulfillment,
        steps: [
          { ...certify, basedOn: ['later'] },
          { ...certify, id: 'later' },
        ],
      },
      ['steps', 0, 'basedOn', 0],
      'earlier single-instance',
    );
  });

  it('requires explicit query scope and a non-conflicting actor', () => {
    expectIssue(
      DomainStorySchema,
      { ...domain([]), steps: [{ ...list, scope: undefined }] },
      ['steps', 0, 'scope'],
    );
    expectIssue(
      DomainStorySchema,
      domain([{ ...draft, deniedActorRefs: [action.actorRef] }]),
      ['steps', 0, 'deniedActorRefs'],
      'cannot also be denied',
    );
    expectIssue(
      DomainStorySchema,
      domain([{ ...draft, deniedActorRefs: ['visitor', 'visitor'] }]),
      ['steps', 0, 'deniedActorRefs'],
      'Duplicate denied actor',
    );
    expectIssue(
      DomainStorySchema,
      domain([{ ...list, deniedActorRefs: ['visitor'] }]),
      ['steps', 0, 'deniedActorRefs'],
      'Public queries cannot deny actors',
    );
    expect(
      DomainStorySchema.safeParse(
        domain([draft, { ...inspect, deniedActorRefs: ['visitor'] }]),
      ).success,
    ).toBe(true);
    expectIssue(
      DomainStorySchema,
      {
        ...domain([]),
        steps: [{ ...list, queryParams: { filter: { enabled: true } } }],
      },
      ['steps', 0, 'queryParams', 'filter'],
    );
    expectIssue(
      DomainStorySchema,
      { ...domain([]), steps: [{ ...list, entitlementRef: 'input.permit' }] },
      ['steps', 0],
    );
  });

  it('allows a separate entitlement fact only for authorized reads', () => {
    const entitled = { ...inspect, entitlementRef: 'input.permit' } as const;
    const inputs = { permit: 'permit' };
    const story = domain(
      [draft, { ...entitled, queryParams: { detail: true } }],
      inputs,
    );
    expect(DomainStorySchema.parse(story)).toEqual(story);
    expectIssue(
      DomainStorySchema,
      domain([draft, { ...entitled, scope: 'public' }], inputs),
      ['steps', 1, 'entitlementRef'],
      'requires authorized scope',
    );
    expectIssue(
      DomainStorySchema,
      domain([draft, entitled]),
      ['steps', 1, 'entitlementRef'],
      'reference an input',
    );
    expectIssue(
      DomainStorySchema,
      domain([draft, { ...entitled, entitlementRef: 'draft' }]),
      ['steps', 1, 'entitlementRef'],
    );
  });

  it('invalidates the original instance and all local aliases after deletion', () => {
    const prefix = [draft, inspect, remove];
    expect(DomainStorySchema.safeParse(domain(prefix)).success).toBe(true);
    expectIssue(
      DomainStorySchema,
      {
        ...domain(prefix),
        steps: [draft, inspect, { ...remove, values: { status: 'removed' } }],
      },
      ['steps', 2],
    );
    for (const targetRef of [draft.id, inspect.id]) {
      expectIssue(
        DomainStorySchema,
        domain([...prefix, { ...inspect, id: 'reread', targetRef }]),
        ['steps', 3, 'targetRef'],
        'deleted instance',
      );
    }
    expectIssue(
      DomainStorySchema,
      domain([...prefix, { ...inspect, id: 'reread', targetRef: remove.id }]),
      ['steps', 3, 'targetRef'],
      'single-instance output',
    );
  });

  it('permits reuse of a linked story under distinct aliases and independent business inputs', () => {
    expect(
      StorySetSchema.safeParse(
        set([
          inventoryScene('first'),
          inventoryScene('second'),
          proof('second#inspect'),
        ]),
      ).success,
    ).toBe(true);
    expect(
      StorySetSchema.safeParse(
        set([note, proof('input.asset')], { asset: 'asset' }),
      ).success,
    ).toBe(true);
  });

  it.each([
    {
      source: 'a later scene',
      scenes: [proof('first#draft'), inventoryScene('first')],
      index: 0,
    },
    {
      source: 'a narrative scene',
      scenes: [note, proof('note#draft')],
      index: 1,
    },
    {
      source: 'a list result',
      scenes: [inventoryScene('first'), proof('first#catalog')],
      index: 1,
    },
    {
      source: 'an unknown step',
      scenes: [inventoryScene('first'), proof('first#absent')],
      index: 1,
    },
  ])('rejects a binding to $source', ({ scenes, index }) => {
    expectBindingIssue(
      set(scenes),
      index,
      'asset',
      'earlier single-instance scene output',
    );
  });

  it('checks story kind and exact input names and types', () => {
    expectIssue(
      StorySetSchema,
      set([{ ...proof('input.asset'), kind: 'domain' }], { asset: 'asset' }),
      ['businessStories', 0, 'scenes', 0, 'storyRef'],
      'Unknown domain story',
    );
    expectBindingIssue(
      set([{ ...proof('input.asset'), bindings: { other: 'input.asset' } }], {
        asset: 'asset',
      }),
      0,
      'asset',
      'Missing binding',
    );
    expectBindingIssue(
      set(
        [
          {
            ...proof('input.asset'),
            bindings: { asset: 'input.asset', other: 'input.asset' },
          },
        ],
        { asset: 'asset' },
      ),
      0,
      'other',
      'Unexpected binding',
    );
    expectBindingIssue(
      set([proof('input.asset')], { asset: 'wrong-type' }),
      0,
      'asset',
      'expected asset',
    );
    const scenarios = set(
      [proof('input.asset'), { ...proof('proof#certify'), id: 'follow-up' }],
      { asset: 'asset' },
    );
    expectBindingIssue(
      scenarios,
      1,
      'asset',
      'has type certificate; expected asset',
    );
  });

  it('rejects duplicate story and scene aliases without requiring unique titles', () => {
    const first = inventoryScene('first');
    expectIssue(
      StorySetSchema,
      set([first, { ...first, sectionId: 'other' }]),
      ['businessStories', 0, 'scenes', 1, 'id'],
      'Duplicate scene alias',
    );
    const stories = set([first]);
    expectIssue(
      StorySetSchema,
      {
        ...stories,
        domainStories: [...stories.domainStories, ...stories.domainStories],
      },
      ['domainStories', 1, 'id'],
      'Duplicate story ID',
    );
  });

  it('requires each section to be contiguous and named consistently across story kinds', () => {
    const first = inventoryScene('first');
    const next = {
      ...proof('first#draft'),
      sectionId: first.sectionId,
      title: first.title,
    };
    expect(StorySetSchema.safeParse(set([first, next, note])).success).toBe(
      true,
    );
    expectIssue(
      BusinessStorySchema,
      business([first, note, next]),
      ['scenes', 2, 'sectionId'],
      'consecutive',
    );
    expectIssue(
      BusinessStorySchema,
      business([first, { ...next, title: 'Other' }]),
      ['scenes', 1, 'title'],
      'same title',
    );
  });

  it('propagates deletion through cross-scene aliases, not across independent invocations', () => {
    const retire = domain(
      [{ ...remove, targetRef: 'input.asset' }],
      { asset: 'asset' },
      'retire',
    );
    const scenarios = (asset: string) => ({
      ...set([
        inventoryScene('first'),
        inventoryScene('second'),
        {
          ...inventoryScene('retire'),
          storyRef: retire.id,
          bindings: { asset },
        },
        proof('first#inspect'),
      ]),
      domainStories: [domain([draft, inspect]), retire],
    });
    expect(StorySetSchema.safeParse(scenarios('second#draft')).success).toBe(
      true,
    );
    expectBindingIssue(
      scenarios('first#draft'),
      3,
      'asset',
      'deleted instance',
    );
  });

  it('detects a use after deletion when two inputs of one scene bind the same instance', () => {
    const retire = domain(
      [
        { ...remove, targetRef: 'input.first' },
        { ...inspect, targetRef: 'input.second' },
      ],
      { first: 'asset', second: 'asset' },
      'retire',
    );
    const scenarios = (second: string) => ({
      ...set(
        [
          {
            ...inventoryScene('retire'),
            storyRef: retire.id,
            bindings: { first: 'input.a', second },
          },
        ],
        { a: 'asset', b: 'asset' },
      ),
      domainStories: [retire],
    });
    expect(StorySetSchema.safeParse(scenarios('input.b')).success).toBe(true);
    expectIssue(
      StorySetSchema,
      scenarios('input.a'),
      ['businessStories', 0, 'scenes', 0, 'storyRef'],
      'input.second refers to a deleted instance',
    );
  });
});
