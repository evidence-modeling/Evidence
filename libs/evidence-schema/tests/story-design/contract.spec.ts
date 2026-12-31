import { describe, expect, it } from 'vitest';
import {
  operationLinkScope,
  storyDependencyOutputs,
  StoryCatalogSchema,
  StorySchema,
  type ResolvedOperationStep,
  type Story,
  type StoryContent,
} from '../../src/index.js';

const action = { actorRef: 'operator', activity: 'Record the outcome' };
const note = {
  id: 'note',
  kind: 'narrative',
  text: 'The team decides to certify the asset.',
} as const;
const source = (...steps: StoryContent[]): Story => ({
  type: 'story',
  id: 'escalation',
  title: 'Escalate',
  inputs: {},
  scenes: [{ id: 'review', title: 'Review', steps }],
});
const record = {
  ...action,
  kind: 'operation',
  id: 'issue',
  objectRef: 'certificate',
  operation: { action: 'create' },
} as const;
const entity = '01234567-89ab-4def-8123-0123456789ab';
const fixture = {
  id: 'memo',
  workObjectRef: entity,
  values: { currency: 'CNY' },
};

function expectIssue(story: unknown, ...path: (string | number)[]) {
  expect(StorySchema.safeParse(story).error?.issues).toContainEqual(
    expect.objectContaining({ path }),
  );
}

describe('authored story contract', () => {
  it('accepts narrative records without an operation or a verification claim', () => {
    const reported = { ...source(note), provenance: 'record' };
    expect(StoryCatalogSchema.parse([reported])).toStrictEqual([reported]);
    expectIssue({ ...reported, provenance: 'verified' }, 'provenance');
    expect(StorySchema.safeParse(source({ ...note, text: ' ' })).success).toBe(
      false,
    );
  });

  it('keeps authored branches independent of execution defaults and partition fields', () => {
    const branch = {
      ...source(record),
      inputs: { asset: 'asset' },
      provenance: 'record',
      kind: 'breach_branch',
      forkedFrom: { storyId: 'inventory', stepId: 'draft' },
      composition: { rootStoryRef: 'inventory' },
    };
    expect(StorySchema.parse(branch)).toStrictEqual(branch);
    expectIssue({ ...branch, kind: 'primary' }, 'forkedFrom');
    expectIssue({ ...branch, forkedFrom: undefined }, 'forkedFrom');
    expectIssue(
      { ...branch, contextRef: '01234567-89ab-0def-8123-0123456789ab' },
      'contextRef',
    );
    expectIssue({ ...branch, composition: {} }, 'composition', 'rootStoryRef');
  });

  it('combines a fork, named prerequisites, sampled facts and role bindings', () => {
    const asOf = '2026-01-15T09:30:00+08:00';
    const main = { ...source(record), id: 'subscription.primary' };
    const branch: Story = {
      ...source({
        ...record,
        id: 'authorization',
        sequence: 3,
        provenance: 'simulation',
        asOf,
        basedOn: ['subscription.primary#issue', 'funds#issue', 'memo'],
        pathParameters: {
          transferId: { stepRef: 'funds#issue', jsonpath: '$.id' },
        },
      }),
      kind: 'breach_branch',
      forkedFrom: {
        storyId: main.id,
        stepId: record.id,
        asOf,
        triggerRuleRef: 'payment.late',
      },
      prerequisites: [{ storyId: 'accounting', alias: 'funds' }],
      cast: [{ roleRef: entity, name: 'Finance owner' }],
      fixtures: [fixture],
    };
    const composed: Story = {
      ...source({
        kind: 'reference',
        id: 'run',
        storyRef: branch.id,
        bindings: {},
      }),
      id: 'review',
      composition: {
        rootStoryRef: branch.id,
        roleBindings: [
          {
            slotStepRef: 'authorization',
            providerStoryId: 'accounting',
            returnStepId: record.id,
            inputBindings: {},
          },
        ],
        prerequisiteBindings: [
          { targetRef: 'funds', instanceOverrides: { timeShift: '+P1D' } },
        ],
      },
    };
    const stories = [main, { ...main, id: 'accounting' }, branch, composed];
    expect(StoryCatalogSchema.parse(stories)).toStrictEqual(stories);
  });

  it('uses distinct story, scene and step identities, not titles or template IDs', () => {
    const call = {
      id: 'first',
      kind: 'reference',
      storyRef: 'inventory',
      bindings: { asset: 'input.a' },
    } as const;
    const first = source(note, call);
    const second = {
      id: 'another',
      title: 'Review',
      steps: [{ ...call, id: 'second', bindings: { asset: 'input.b' } }],
    };
    const valid = {
      ...first,
      inputs: { a: 'asset', b: 'asset' },
      scenes: [...first.scenes, second],
    };
    expect(StorySchema.parse(valid)).toStrictEqual(valid);
    expect(
      StoryCatalogSchema.safeParse([valid, first]).error?.issues,
    ).toContainEqual(expect.objectContaining({ path: [1, 'id'] }));
    expectIssue(
      { ...valid, scenes: [...first.scenes, { ...second, id: 'review' }] },
      'scenes',
      1,
      'id',
    );
    for (const id of ['first', 'note', 'input.a'])
      expectIssue(
        {
          ...valid,
          scenes: [...first.scenes, { ...second, steps: [{ ...record, id }] }],
        },
        'scenes',
        1,
        'steps',
        0,
        'id',
      );
  });

  it('requires query scope and scalar parameters and rejects values on deletion', () => {
    const query = {
      ...record,
      operation: { action: 'read', cardinality: 'many' },
      scope: 'public',
    } as const;
    expect(StorySchema.parse(source(query))).toStrictEqual(source(query));
    const scene = source(query).scenes[0]!;
    for (const step of [
      { ...query, scope: undefined },
      { ...query, queryParams: { filter: { enabled: true } } },
      {
        ...record,
        operation: { action: 'delete' },
        targetRef: 'draft',
        values: {},
      },
    ]) {
      expect(
        StorySchema.safeParse({
          ...source(query),
          scenes: [{ ...scene, steps: [step] }],
        }).success,
      ).toBe(false);
    }
  });
});

type Operations = Parameters<typeof storyDependencyOutputs>[0];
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
const issue = (id: string, ...basedOn: string[]): ResolvedOperationStep => ({
  ...action,
  id,
  operation: 'issue',
  evidenceRef: 'certificate',
  basedOn,
});
const inventory = (...steps: ResolvedOperationStep[]): Operations => ({
  id: 'inventory',
  inputs: {},
  steps,
});
const certification: Operations = {
  id: 'certification',
  inputs: { asset: 'asset' },
  steps: [issue('certify', 'input.asset')],
};
const retire: Operations = {
  id: 'retire',
  inputs: { asset: 'asset' },
  steps: [{ ...remove, targetRef: 'input.asset' }],
};

function scope(
  inputs: Story['inputs'] = {},
  providers: Operations[] = [],
  compositions: string[] = [],
) {
  const check = operationLinkScope(
    inputs,
    new Map(providers.map((item) => [item.id, item])),
    new Set(compositions),
  );
  const issues: { path: (string | number)[]; message: string }[] = [];
  return (
    operations: Operations,
    alias = operations.id,
    bindings?: Record<string, string>,
  ) => {
    check(operations, alias, bindings ?? {}, !bindings, (path, message) => {
      issues.push({ path, message });
    });
    return issues;
  };
}

const problem = (message: string, ...path: (string | number)[]) => ({
  path,
  message: expect.stringContaining(message),
});
const stepProblem = (
  index: number,
  message: string,
  ...path: (string | number)[]
) => problem(message, 'steps', index, ...path);

describe('resolved operation links', () => {
  it('checks writes, causes and path parameters against earlier single-instance outputs', () => {
    expect(
      scope()(inventory({ ...draft, uses: { source: 'input.absent' } })),
    ).toContainEqual(stepProblem(0, 'reference an input', 'uses', 'source'));
    const first = {
      ...issue('first', 'later'),
      pathParameters: { id: { stepRef: 'unknown', jsonpath: '$.id' } },
    };
    expect(scope()(inventory(first, issue('later')))).toEqual([
      stepProblem(0, 'earlier single-instance', 'basedOn', 0),
      stepProblem(
        0,
        'earlier single-instance',
        'pathParameters',
        'id',
        'stepRef',
      ),
    ]);
  });

  it('rejects conflicting actors, duplicate denials and public exclusions', () => {
    for (const [step, reason] of [
      [
        { ...draft, deniedActorRefs: [action.actorRef] },
        'cannot also be denied',
      ],
      [
        { ...draft, deniedActorRefs: ['visitor', 'visitor'] },
        'Duplicate denied actor',
      ],
      [
        { ...list, deniedActorRefs: ['visitor'] },
        'Public queries cannot deny actors',
      ],
    ] as const) {
      expect(
        scope()(
          inventory({ ...step, deniedActorRefs: [...step.deniedActorRefs] }),
        ),
      ).toContainEqual(stepProblem(0, reason, 'deniedActorRefs'));
    }
    expect(
      scope()(inventory(draft, { ...inspect, deniedActorRefs: ['visitor'] })),
    ).toEqual([]);
  });

  it('accepts entitlements only for authorized reads and only when available', () => {
    for (const step of [inspect, list]) {
      const entitled = {
        ...step,
        entitlementRef: 'input.permit',
        scope: 'authorized',
      } as const;
      const inputs = { permit: 'permit' };
      expect(scope(inputs)(inventory(draft, entitled))).toEqual([]);
      expect(scope()(inventory(draft, entitled))).toContainEqual(
        stepProblem(1, 'reference an input', 'entitlementRef'),
      );
      expect(
        scope(inputs)(inventory(draft, { ...entitled, scope: 'public' })),
      ).toContainEqual(
        stepProblem(1, 'requires authorized scope', 'entitlementRef'),
      );
    }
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
    expect(scope()(inventory(draft, navigation, reread))).toEqual([]);
    expect(
      scope()(inventory(draft, { ...navigation, halRel: undefined })),
    ).toContainEqual(stepProblem(1, 'expected receipt', 'targetRef'));
  });

  it('invalidates both the original and local aliases without exporting a deletion', () => {
    for (const targetRef of [draft.id, inspect.id, remove.id]) {
      const read = { ...inspect, id: 'again', targetRef };
      expect(scope()(inventory(draft, inspect, remove, read))).toEqual([
        stepProblem(
          3,
          targetRef === remove.id
            ? 'single-instance output'
            : 'deleted instance',
          'targetRef',
        ),
      ]);
    }
  });

  it('resolves transitive prerequisites through a fork only up to each cutoff', () => {
    const agreement = {
      id: 'agreement',
      inputs: {},
      steps: [issue('before'), issue('after', 'before')],
    };
    const enrollment = {
      id: 'enrollment',
      inputs: {},
      prerequisites: [{ storyId: agreement.id, stepId: 'before' }],
      steps: [issue('enrolled', 'agreement#before')],
    };
    const activation = {
      id: 'activation',
      inputs: {},
      prerequisites: [{ storyId: enrollment.id }],
      steps: [issue('granted', 'agreement#before'), issue('later', 'granted')],
    };
    const renewal = {
      id: 'renewal',
      inputs: {},
      forkedFrom: { storyId: activation.id, stepId: 'granted' },
      steps: [
        issue(
          'renew',
          'agreement#before',
          'enrollment#enrolled',
          'activation#granted',
        ),
      ],
    };
    const providers = [agreement, enrollment, activation];
    const check = (item: Operations) => scope({}, providers)(item);
    expect(check(renewal)).toEqual([]);
    for (const ref of [
      'agreement#after',
      'activation#later',
      'renewal#future',
    ]) {
      expect(
        check({ ...renewal, steps: [issue('renew', ref), issue('future')] }),
      ).toEqual([stepProblem(0, 'earlier single-instance', 'basedOn', 0)]);
    }
    expect(
      check({
        ...renewal,
        forkedFrom: { storyId: activation.id, stepId: 'missing' },
      }),
    ).toContainEqual(
      problem('Unknown dependency step', 'forkedFrom', 'stepId'),
    );
    expect(
      check({ ...renewal, prerequisites: [{ storyId: 'unknown' }] }),
    ).toContainEqual(
      problem('Unknown prerequisite', 'prerequisites', 0, 'storyId'),
    );
  });

  it('publishes only live aliases and descendants at each dependency cutoff', () => {
    const provider = inventory(
      draft,
      inspect,
      { ...draft, id: 'child', parentRef: 'inspect' },
      remove,
    );
    const consumer = {
      id: 'consumer',
      inputs: {},
      prerequisites: [{ storyId: provider.id, stepId: 'child' }],
      steps: [{ ...inspect, targetRef: 'inventory#child' }],
    };
    const providers = new Map([[provider.id, provider]]);
    const live = storyDependencyOutputs(consumer, providers);
    expect(live.get('inventory#draft')).toEqual({
      type: 'asset',
      ref: 'inventory#draft',
    });
    expect(live.get('inventory#inspect')).toBe(live.get('inventory#draft'));
    expect(live.get('inventory#child')?.parent).toBe(
      live.get('inventory#draft'),
    );
    expect(
      storyDependencyOutputs(
        { ...consumer, prerequisites: [{ storyId: provider.id }] },
        providers,
      ).size,
    ).toBe(0);
    expect(
      scope({}, [provider])({
        ...consumer,
        steps: [
          { ...remove, targetRef: 'inventory#inspect' },
          ...consumer.steps,
        ],
      }),
    ).toEqual([stepProblem(1, 'deleted instance', 'targetRef')]);
  });

  it('shares deletion through unaliased dependencies but isolates a named replay', () => {
    const provider = inventory(draft);
    const cleanup = {
      ...retire,
      inputs: {},
      steps: [{ ...remove, targetRef: 'inventory#draft' }],
      prerequisites: [{ storyId: provider.id }],
    };
    const reader = {
      id: 'consumer',
      inputs: {},
      steps: [{ ...inspect, targetRef: 'inventory#draft' }],
      prerequisites: [
        { storyId: cleanup.id, alias: 'isolated' },
        { storyId: provider.id },
      ],
    };
    const check = (item: Operations) => scope({}, [provider, cleanup])(item);
    expect(check(reader)).toEqual([]);
    expect(
      check({ ...reader, prerequisites: [{ storyId: cleanup.id }] }),
    ).toEqual([stepProblem(0, 'earlier single-instance', 'targetRef')]);
  });

  it('isolates aliased replay outputs, respecting their types and cutoffs', () => {
    const seed = { id: 'seed', inputs: {}, steps: [issue('certify')] };
    const provider = {
      id: 'provider',
      inputs: {},
      prerequisites: [{ storyId: seed.id }],
      steps: [issue('other', 'seed#certify'), issue('later', 'other')],
    };
    const reader = {
      id: 'reader',
      inputs: {},
      prerequisites: [
        { storyId: provider.id, alias: 'copy', stepId: 'other' },
        { storyId: provider.id, alias: 'full' },
      ],
      steps: [issue('certify', 'copy#other', 'full#later')],
    };
    const check = (item: Operations) => scope({}, [seed, provider])(item);
    expect(check(reader)).toEqual([]);
    for (const ref of ['seed#certify', 'provider#other', 'copy#later']) {
      expect(check({ ...reader, steps: [issue('certify', ref)] })).toEqual([
        stepProblem(0, 'earlier single-instance', 'basedOn', 0),
      ]);
    }
    expect(
      check({ ...reader, steps: [{ ...inspect, targetRef: 'copy#other' }] }),
    ).toEqual([
      stepProblem(0, 'has type certificate; expected asset', 'targetRef'),
    ]);
  });

  it('treats composition as query context without exposing its internal steps', () => {
    const read = {
      ...inspect,
      readKind: 'canonical_detail',
      targetRef: undefined,
    } as const;
    const reader = {
      id: 'reader',
      inputs: {},
      prerequisites: [{ storyId: 'review' }],
      steps: [read],
    };
    const check = (item: Operations) => scope({}, [], ['review'])(item);
    expect(check(reader)).toEqual([]);
    expect(scope()(reader)).toEqual([
      problem('Unknown prerequisite', 'prerequisites', 0, 'storyId'),
    ]);
    expect(
      check({
        ...reader,
        prerequisites: [{ storyId: 'review', stepId: 'certify' }],
      }),
    ).toEqual([problem('has no step outputs', 'prerequisites', 0, 'stepId')]);
    expect(
      check({ ...reader, steps: [{ ...read, targetRef: 'review#certify' }] }),
    ).toEqual([stepProblem(0, 'earlier single-instance', 'targetRef')]);
    expect(check({ ...reader, steps: [draft] })).toEqual([
      problem('only a query context', 'prerequisites', 0, 'storyId'),
    ]);
  });

  it('prevents fixture aliases from colliding with inputs, other fixtures or steps', () => {
    for (const id of ['input.asset', 'asset', 'certify', 'memo']) {
      const item = {
        ...certification,
        fixtures: [fixture, { ...fixture, id }],
      };
      expect(scope(item.inputs)(item)).toContainEqual(
        expect.objectContaining({ path: ['fixtures', 1, 'id'] }),
      );
    }
  });

  it('never exposes collections, internal inputs or expected failures as single instances', () => {
    const expectDenial = { '$.status': 403 };
    const rejectedRead = { ...inspect, expect: expectDenial };
    const provider = inventory(
      draft,
      { ...remove, targetRef: draft.id, expect: expectDenial },
      inspect,
    );
    const reader = {
      id: 'consumer',
      inputs: {},
      steps: [{ ...inspect, targetRef: 'inventory#inspect' }],
      prerequisites: [{ storyId: provider.id }],
    };
    expect(scope({}, [provider])(reader)).toEqual([]);
    expect(scope({}, [inventory(draft, rejectedRead)])(reader)).toEqual([
      stepProblem(0, 'earlier single-instance', 'targetRef'),
    ]);
    expect(
      scope()(inventory({ ...draft, expect: expectDenial }, inspect)),
    ).toEqual([stepProblem(1, 'earlier single-instance', 'targetRef')]);
    expect(
      scope()(
        inventory(
          { ...issue('first'), expect: expectDenial },
          issue('again', 'first'),
        ),
      ),
    ).toEqual([stepProblem(1, 'earlier single-instance', 'basedOn', 0)]);
    for (const asset of [
      'first#inspect',
      'first#catalog',
      'first#input.asset',
    ]) {
      const check = scope({ original: 'asset' });
      check(
        { ...inventory(draft, rejectedRead, list), inputs: { asset: 'asset' } },
        'first',
        { asset: 'input.original' },
      );
      expect(check(certification, 'proof', { asset })).toEqual([
        problem('Unknown binding', 'bindings', 'asset'),
      ]);
    }
  });

  it('propagates deletions through bindings and descendants, not independent invocations', () => {
    const grow = {
      ...retire,
      id: 'grow',
      steps: [
        { ...draft, id: 'part', parentRef: 'input.asset' },
        { ...draft, id: 'detail', parentRef: 'part' },
        { ...inspect, targetRef: 'detail' },
      ],
    };
    for (const asset of ['first#inspect', 'grow#inspect']) {
      const scenario = (deleted: string) => {
        const check = scope();
        check(inventory(draft, inspect), 'first', {});
        check(inventory(draft, inspect), 'second', {});
        check(grow, 'grow', { asset: 'first#draft' });
        check(retire, 'retire', { asset: deleted });
        return check(certification, 'proof', { asset });
      };
      expect(scenario('second#draft')).toEqual([]);
      expect(scenario('first#draft')).toEqual([
        problem('deleted instance', 'bindings', 'asset'),
      ]);
    }
  });

  it('detects a use after deletion when two bindings point to the same input', () => {
    const call = {
      ...retire,
      inputs: { first: 'asset', second: 'asset' },
      steps: [
        { ...remove, targetRef: 'input.first' },
        { ...inspect, targetRef: 'input.second' },
      ],
    };
    const scenario = (second: string) =>
      scope({ a: 'asset', b: 'asset' })(call, 'remove', {
        first: 'input.a',
        second,
      });
    expect(scenario('input.b')).toEqual([]);
    expect(scenario('input.a')).toEqual([
      stepProblem(1, 'input.second refers to a deleted instance', 'targetRef'),
    ]);
  });
});
