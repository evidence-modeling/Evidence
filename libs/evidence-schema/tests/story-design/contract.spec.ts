import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  BusinessStorySchema,
  DomainStorySchema,
  FulfillmentStorySchema,
  StorySchema,
  StorySetSchema,
  type StorySet,
} from '../../src/index.js';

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

  it('keeps authored branches independent of execution defaults and partition fields', () => {
    const source = {
      type: 'story',
      id: 'escalation',
      title: 'Escalate',
      inputs: { asset: 'asset' },
      provenance: 'record',
      kind: 'breach_branch',
      forkedFrom: { storyId: 'inventory', stepId: 'draft' },
      composition: { rootStoryRef: 'inventory' },
      scenes: [
        {
          id: 'review',
          title: 'Review',
          steps: [
            {
              ...action,
              kind: 'operation',
              id: 'issue',
              objectRef: 'certificate',
              operation: { action: 'create' },
            },
          ],
        },
      ],
    };
    expect(StorySchema.parse(source)).toStrictEqual(source);
    expectIssue(StorySchema, { ...source, kind: 'primary' }, ['forkedFrom']);
    expectIssue(
      StorySchema,
      { ...source, contextRef: '01234567-89ab-0def-8123-0123456789ab' },
      ['contextRef'],
    );
    expectIssue(StorySchema, { ...source, composition: {} }, [
      'composition',
      'rootStoryRef',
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
    const entitledList = { ...list, entitlementRef: 'input.permit' };
    const inputs = { permit: 'permit' };
    expectIssue(
      DomainStorySchema,
      domain([entitledList], inputs),
      ['steps', 0, 'entitlementRef'],
      'requires authorized scope',
    );
    expect(
      DomainStorySchema.safeParse(
        domain([{ ...entitledList, scope: 'authorized' }], inputs),
      ).success,
    ).toBe(true);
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

  it('keeps explicit navigation distinct from reading an existing instance', () => {
    const navigation = {
      ...inspect,
      entityRef: 'receipt',
      readKind: 'canonical_detail',
      halRel: 'receipt',
    } as const;
    const reread = {
      ...inspect,
      id: 'reread',
      entityRef: 'receipt',
      targetRef: navigation.id,
    };
    expect(
      DomainStorySchema.safeParse(domain([draft, navigation, reread])).success,
    ).toBe(true);
    expectIssue(
      DomainStorySchema,
      domain([draft, { ...navigation, halRel: undefined }]),
      ['steps', 1, 'targetRef'],
      'expected receipt',
    );
  });

  it('does not make internal scene inputs available as outputs', () => {
    const inputOnly = {
      ...inventoryScene('first'),
      bindings: { asset: 'input.asset' },
    };
    const sources = {
      ...set([inputOnly, proof('first#input.asset')], { asset: 'asset' }),
      domainStories: [domain([draft], { asset: 'asset' })],
    };
    expectBindingIssue(
      sources,
      1,
      'asset',
      'earlier single-instance scene output',
    );
  });

  it('combines a fulfillment branch, named prerequisites, sampled facts, and role bindings', () => {
    const entity = '01234567-89ab-4def-8123-0123456789ab';
    const asOf = '2026-01-15T09:30:00+08:00';
    const recorded = {
      ...certify,
      actorRef: entity,
      evidenceRef: entity,
      basedOn: [],
    };
    const primary: Fulfillment = {
      ...fulfillment,
      id: 'subscription.primary',
      contextRef: entity,
      inputs: {},
      steps: [recorded],
    };
    const escalation: Fulfillment = {
      ...primary,
      id: 'escalation',
      kind: 'breach_branch',
      forkedFrom: {
        storyId: primary.id,
        stepId: recorded.id,
        asOf,
        triggerRuleRef: 'payment.late',
      },
      prerequisites: [{ storyId: 'accounting', alias: 'funds' }],
      cast: [{ roleRef: entity, name: 'Finance owner' }],
      fixtures: [
        { id: 'memo', workObjectRef: entity, values: { currency: 'CNY' } },
      ],
      steps: [
        {
          ...recorded,
          id: 'authorization',
          sequence: 3,
          provenance: 'simulation',
          asOf,
          basedOn: ['subscription.primary#certify', 'funds#certify', 'memo'],
          pathParameters: {
            transferId: { stepRef: 'funds#certify', jsonpath: '$.id' },
          },
        },
      ],
    };
    const assembly = {
      rootStoryRef: escalation.id,
      roleBindings: [
        {
          slotStepRef: 'authorization',
          providerStoryId: 'accounting',
          returnStepId: recorded.id,
          inputBindings: {},
        },
      ],
      prerequisiteBindings: [
        { targetRef: 'funds', instanceOverrides: { timeShift: '+P1D' } },
      ],
    };
    const businessStory: Business = {
      ...business([
        { ...proof('input.asset'), storyRef: escalation.id, bindings: {} },
      ]),
      assembly,
    };
    const sources = {
      businessStories: [businessStory],
      domainStories: [],
      fulfillmentStories: [
        primary,
        { ...primary, id: 'accounting' },
        escalation,
      ],
    };
    expect(StorySetSchema.parse(sources)).toEqual(sources);
    expectIssue(
      FulfillmentStorySchema,
      { ...escalation, contextRef: '01234567-89ab-0def-8123-0123456789ab' },
      ['contextRef'],
    );
    expectIssue(
      FulfillmentStorySchema,
      { ...escalation, forkedFrom: undefined },
      ['forkedFrom'],
    );
    expectIssue(
      StorySetSchema,
      {
        ...sources,
        fulfillmentStories: [primary, { ...escalation, prerequisites: [] }],
      },
      ['fulfillmentStories', 1, 'steps', 0, 'basedOn', 1],
      'earlier single-instance',
    );
  });

  it('resolves all reachable unaliased prerequisites through a fork, up to each cutoff', () => {
    const issue = (id: string, ...basedOn: string[]) => ({
      ...certify,
      id,
      basedOn,
    });
    const agreement: Fulfillment = {
      ...fulfillment,
      id: 'agreement',
      inputs: {},
      steps: [issue('before'), issue('after', 'before')],
    };
    const enrollment: Fulfillment = {
      ...agreement,
      id: 'enrollment',
      prerequisites: [{ storyId: agreement.id, stepId: 'before' }],
      steps: [issue('enrolled', 'agreement#before')],
    };
    const activation: Fulfillment = {
      ...agreement,
      id: 'activation',
      prerequisites: [{ storyId: enrollment.id }],
      steps: [issue('granted', 'agreement#before'), issue('later', 'granted')],
    };
    const renewal: Fulfillment = {
      ...agreement,
      id: 'renewal',
      kind: 'breach_branch',
      forkedFrom: { storyId: activation.id, stepId: 'granted' },
      steps: [
        {
          ...issue(
            'renew',
            'agreement#before',
            'enrollment#enrolled',
            'activation#granted',
          ),
          pathParameters: {
            account: { stepRef: 'agreement#before', jsonpath: '$.id' },
          },
        },
      ],
    };
    const scenario = (reader: Fulfillment) => ({
      ...set([]),
      businessStories: [],
      fulfillmentStories: [reader, agreement, activation, enrollment],
    });
    expect(FulfillmentStorySchema.safeParse(renewal).success).toBe(true);
    expect(StorySetSchema.safeParse(scenario(renewal)).success).toBe(true);
    for (const ref of [
      'agreement#after',
      'activation#later',
      'renewal#future',
    ]) {
      expectIssue(
        StorySetSchema,
        scenario({ ...renewal, steps: [issue('renew', ref), issue('future')] }),
        ['fulfillmentStories', 0, 'steps', 0, 'basedOn', 0],
        'earlier single-instance',
      );
    }
    expectIssue(
      StorySetSchema,
      scenario({
        ...renewal,
        forkedFrom: { storyId: activation.id, stepId: 'missing' },
      }),
      ['fulfillmentStories', 0, 'forkedFrom', 'stepId'],
      'Unknown dependency step',
    );
    expectIssue(
      StorySetSchema,
      scenario({ ...renewal, prerequisites: [{ storyId: 'unknown' }] }),
      ['fulfillmentStories', 0, 'prerequisites', 0, 'storyId'],
      'Unknown prerequisite',
    );
  });

  it('publishes only live dependency aliases and descendants at each cutoff', () => {
    const provider = domain([
      draft,
      inspect,
      { ...draft, id: 'child', parentRef: 'inspect' },
      remove,
    ]);
    const consumer = (targetRef: string, cutoff?: string): Domain => ({
      ...domain([{ ...inspect, targetRef }], {}, 'consumer'),
      prerequisites: [{ storyId: provider.id, stepId: cutoff }],
    });
    const scenario = (reader: Domain) => ({
      businessStories: [],
      domainStories: [provider, reader],
      fulfillmentStories: [],
    });
    for (const ref of [
      'inventory#draft',
      'inventory#inspect',
      'inventory#child',
    ]) {
      expect(
        StorySetSchema.safeParse(scenario(consumer(ref, 'child'))).success,
      ).toBe(true);
      expectIssue(
        StorySetSchema,
        scenario(consumer(ref)),
        ['domainStories', 1, 'steps', 0, 'targetRef'],
        'earlier single-instance',
      );
    }
    const imports = consumer('inventory#child', 'child');
    expectIssue(
      StorySetSchema,
      scenario({
        ...imports,
        steps: [
          { ...remove, targetRef: 'inventory#inspect' },
          { ...inspect, targetRef: 'inventory#child' },
        ],
      }),
      ['domainStories', 1, 'steps', 1, 'targetRef'],
      'deleted instance',
    );
  });

  it('shares deletion through unaliased dependencies but isolates a named replay', () => {
    const provider = domain([draft]);
    const retire: Domain = {
      ...domain([{ ...remove, targetRef: 'inventory#draft' }], {}, 'retire'),
      prerequisites: [{ storyId: provider.id }],
    };
    const inspectLeft: Domain = {
      ...domain([{ ...inspect, targetRef: 'inventory#draft' }], {}, 'consumer'),
      prerequisites: [
        { storyId: retire.id, alias: 'isolated' },
        { storyId: provider.id },
      ],
    };
    const scenario = (consumer: Domain) => ({
      businessStories: [],
      domainStories: [provider, retire, consumer],
      fulfillmentStories: [],
    });
    expect(StorySetSchema.safeParse(scenario(inspectLeft)).success).toBe(true);
    expectIssue(
      StorySetSchema,
      scenario({ ...inspectLeft, prerequisites: [{ storyId: retire.id }] }),
      ['domainStories', 2, 'steps', 0, 'targetRef'],
      'earlier single-instance',
    );
  });

  it('does not export expected rejections or delete an instance on a rejected operation', () => {
    const expectDenial = { '$.status': 403 };
    const provider = domain([
      draft,
      { ...remove, targetRef: draft.id, expect: expectDenial },
      inspect,
    ]);
    const publication = {
      businessStories: [],
      domainStories: [
        provider,
        {
          ...domain(
            [{ ...inspect, targetRef: 'inventory#inspect' }],
            {},
            'consumer',
          ),
          prerequisites: [{ storyId: provider.id }],
        },
      ],
      fulfillmentStories: [],
    };
    expect(StorySetSchema.safeParse(publication).success).toBe(true);
    expectIssue(
      StorySetSchema,
      {
        ...publication,
        domainStories: [
          domain([draft, { ...inspect, expect: expectDenial }]),
          publication.domainStories[1],
        ],
      },
      ['domainStories', 1, 'steps', 0, 'targetRef'],
      'earlier single-instance',
    );
    expectIssue(
      DomainStorySchema,
      domain([{ ...draft, expect: expectDenial }, inspect]),
      ['steps', 1, 'targetRef'],
      'earlier single-instance',
    );
    expectBindingIssue(
      {
        ...set([inventoryScene('first'), proof('first#inspect')]),
        domainStories: [domain([draft, { ...inspect, expect: expectDenial }])],
      },
      1,
      'asset',
      'earlier single-instance scene output',
    );
    expectIssue(
      FulfillmentStorySchema,
      {
        ...fulfillment,
        steps: [
          { ...certify, expect: expectDenial },
          { ...certify, id: 'follow-up', basedOn: [certify.id] },
        ],
      },
      ['steps', 1, 'basedOn', 0],
      'earlier single-instance',
    );
  });

  it('keeps aliased replays isolated and uses the reached output type', () => {
    const seed: Fulfillment = {
      ...fulfillment,
      inputs: {},
      steps: [{ ...certify, basedOn: [] }],
    };
    const provider: Fulfillment = {
      ...seed,
      id: 'provider',
      prerequisites: [{ storyId: seed.id }],
      steps: [
        { ...certify, id: 'other', basedOn: [`${seed.id}#certify`] },
        { ...certify, id: 'later', basedOn: ['other'] },
      ],
    };
    const reader: Fulfillment = {
      ...seed,
      id: 'reader',
      prerequisites: [
        { storyId: provider.id, alias: 'copy', stepId: 'other' },
        { storyId: provider.id, alias: 'full' },
      ],
      steps: [{ ...certify, basedOn: ['copy#other', 'full#later'] }],
    };
    const scenario = (consumer: Fulfillment) => ({
      businessStories: [],
      domainStories: [],
      fulfillmentStories: [seed, provider, consumer],
    });
    expect(StorySetSchema.safeParse(scenario(reader)).success).toBe(true);
    for (const ref of [`${seed.id}#certify`, 'provider#other', 'copy#later']) {
      expectIssue(
        StorySetSchema,
        scenario({ ...reader, steps: [{ ...certify, basedOn: [ref] }] }),
        ['fulfillmentStories', 2, 'steps', 0, 'basedOn', 0],
        'earlier single-instance',
      );
    }
    expectIssue(
      StorySetSchema,
      scenario({
        ...reader,
        steps: [
          {
            ...action,
            id: 'wrong-type',
            operation: 'read',
            scope: 'own',
            evidenceRef: 'other-evidence',
            targetRef: 'copy#other',
          },
        ],
      }),
      ['fulfillmentStories', 2, 'steps', 0, 'targetRef'],
      'has type certificate; expected other-evidence',
    );
  });

  it('admits an assembly as query context without making its steps available', () => {
    const issuer: Fulfillment = {
      ...fulfillment,
      inputs: {},
      steps: [{ ...certify, basedOn: [] }],
    };
    const assembly: Business = {
      ...business([{ ...proof('input.asset'), bindings: {} }]),
      assembly: { rootStoryRef: issuer.id },
    };
    const read = {
      ...action,
      id: 'browse',
      operation: 'read',
      scope: 'own',
      evidenceRef: 'certificate',
      readKind: 'canonical_detail',
    } as const;
    const reader: Fulfillment = {
      ...issuer,
      id: 'read-certificates',
      origin: 'authored',
      prerequisites: [{ storyId: assembly.id }],
      steps: [read],
    };
    const scenario = (consumer: Fulfillment, context = assembly) => ({
      businessStories: [context],
      domainStories: [],
      fulfillmentStories: [issuer, consumer],
    });
    expect(StorySetSchema.safeParse(scenario(reader)).success).toBe(true);
    expectIssue(
      StorySetSchema,
      scenario(reader, { ...assembly, assembly: undefined }),
      ['fulfillmentStories', 1, 'prerequisites', 0, 'storyId'],
      'Unknown prerequisite',
    );
    expectIssue(
      StorySetSchema,
      scenario({
        ...reader,
        prerequisites: [{ storyId: assembly.id, stepId: 'certify' }],
      }),
      ['fulfillmentStories', 1, 'prerequisites', 0, 'stepId'],
      'has no step outputs',
    );
    expectIssue(
      StorySetSchema,
      scenario({
        ...reader,
        steps: [{ ...read, targetRef: `${assembly.id}#certify` }],
      }),
      ['fulfillmentStories', 1, 'steps', 0, 'targetRef'],
      'earlier single-instance',
    );
    expectIssue(
      StorySetSchema,
      scenario({ ...reader, steps: issuer.steps }),
      ['fulfillmentStories', 1, 'prerequisites', 0, 'storyId'],
      'only a query context',
    );
  });

  it('reserves input references and prevents fixture alias collisions', () => {
    expectIssue(
      DomainStorySchema,
      domain([
        { ...draft, id: 'input.permit' },
        {
          ...inspect,
          targetRef: 'input.permit',
          entitlementRef: 'input.permit',
        },
      ]),
      ['steps', 0, 'id'],
      'input namespace',
    );
    const fixture = {
      id: 'memo',
      workObjectRef: '01234567-89ab-4def-8123-0123456789ab',
      values: {},
    };
    for (const id of ['input.asset', 'asset', 'certify', 'memo']) {
      expectIssue(
        FulfillmentStorySchema,
        { ...fulfillment, fixtures: [fixture, { ...fixture, id }] },
        ['fixtures', 1, 'id'],
      );
    }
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

  it('invalidates descendants when an ancestor is deleted across scenes', () => {
    const grow = domain(
      [
        { ...draft, id: 'part', parentRef: 'input.asset' },
        { ...draft, id: 'detail', parentRef: 'part' },
        { ...inspect, targetRef: 'detail' },
      ],
      { asset: 'asset' },
      'grow',
    );
    const retire = domain(
      [{ ...remove, targetRef: 'input.asset' }],
      { asset: 'asset' },
      'retire',
    );
    const scenario = (asset: string) => ({
      ...set([
        inventoryScene('first'),
        inventoryScene('second'),
        {
          ...inventoryScene('grow'),
          storyRef: grow.id,
          bindings: { asset: 'first#draft' },
        },
        {
          ...inventoryScene('retire'),
          storyRef: retire.id,
          bindings: { asset },
        },
        proof('grow#inspect'),
      ]),
      domainStories: [domain([draft]), grow, retire],
    });
    expect(StorySetSchema.safeParse(scenario('second#draft')).success).toBe(
      true,
    );
    expectBindingIssue(scenario('first#draft'), 4, 'asset', 'deleted instance');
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
