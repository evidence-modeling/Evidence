import { describe, expect, it } from 'vitest';
import {
  StoryCatalogSchema,
  StorySchema,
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
  id: 'create',
  objectRef: 'certificate',
  operation: { action: 'create' },
} as const;
const entity = '01234567-89ab-4def-8123-0123456789ab';
const fixture = {
  id: 'memo',
  objectRef: entity,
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
        basedOn: ['subscription.primary#create', 'funds#create', 'memo'],
        pathParameters: {
          transferId: { stepRef: 'funds#create', jsonpath: '$.id' },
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
