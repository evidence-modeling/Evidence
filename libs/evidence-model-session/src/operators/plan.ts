import type { DomainModelDocument } from '@evidence/schema';
import type { operatorContracts } from '../contracts.js';
import {
  MAX_PLAN_OPERATIONS,
  type ChangeCommand,
  type ChangePlan,
  type ModelVersion,
  type PlannedCommand,
} from '@evidence/model-core/change-plan';
import type { z } from 'zod';
import type {
  MutateRulesInputSchema,
  UpsertEntitiesInputSchema,
  UpsertRelationshipsInputSchema,
} from '@evidence/model-core/host-inputs';
import { fail } from '../mutations/guards.js';
import type { UpsertStoriesInputSchema } from '../mutations/batchStories.js';

/** Synchronous fragments of a host plan, bound to the current session snapshot.
 * Optional properties in typed UI input can be explicitly undefined. Omit them
 * without changing the caller's input or copying already JSON-shaped branches. */
function omitAbsent(
  value: unknown,
  clears?: ReadonlyMap<object, readonly string[]>,
): unknown {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    let copy: unknown[] | undefined;
    for (const [index, child] of value.entries()) {
      const next = omitAbsent(child, clears);
      if (next !== child) (copy ??= value.slice())[index] = next;
    }
    return copy ?? value;
  }
  const source = value as Record<string, unknown>;
  let copy: Record<string, unknown> | undefined;
  for (const key of Object.keys(source)) {
    const child = source[key];
    if (child === undefined) {
      copy ??= { ...source };
      if (clears?.get(source)?.includes(key)) copy[key] = null;
      else delete copy[key];
    } else {
      const next = omitAbsent(child, clears);
      if (next !== child) (copy ??= { ...source })[key] = next;
    }
  }
  return copy ?? source;
}

const ruleClears = ['notes', 'counterexamples'];
const fieldClears = ['notes', 'timeRole', 'derivedByRuleRef', 'keyData'];
const definitionClears = [
  'notes',
  'timeRole',
  'derivedByRuleRef',
  'source',
  'immutable',
];

function clearableFields(command: ChangeCommand) {
  let fields: Map<object, string[]> | undefined;
  function mark(input: Record<string, unknown>, keys: string[]) {
    if (
      keys.some((key) => Object.hasOwn(input, key) && input[key] === undefined)
    )
      (fields ??= new Map()).set(input, keys);
  }
  if (command.op === 'merge_rule') mark(command.rule, ruleClears);
  if (command.op === 'patch_rule') mark(command.patch, ruleClears);
  if (command.op === 'merge_entities')
    for (const entity of command.entities)
      for (const field of entity.attributes?.upsert ?? []) {
        if ('patch' in field) mark(field.patch, fieldClears);
        else mark(field, definitionClears);
      }
  return fields;
}

export class OperatorPlan {
  readonly commands: PlannedCommand[] = [];
  constructor(private readonly name: string) {}

  /** Host plans do not request grants or declare impact. The session derives
   * the actual affected objects and flows from the completed draft. */
  build(base: ModelVersion): ChangePlan {
    return {
      base,
      commands: this.commands,
      reads: [],
      writes: [],
      requiredDecisions: [],
      affectedFlows: [],
    };
  }

  add(command: ChangeCommand, inputPath?: string) {
    if (this.commands.length >= MAX_PLAN_OPERATIONS)
      fail(
        'operator.rejected',
        `变更数量超过 ${MAX_PLAN_OPERATIONS} 条，请分批提交。`,
      );
    this.commands.push({
      command: omitAbsent(command, clearableFields(command)) as ChangeCommand,
      origin: {
        kind: 'operator',
        name: this.name,
        ...(inputPath && { inputPath }),
      },
    });
  }

  entities(entities: z.output<typeof UpsertEntitiesInputSchema>['entities']) {
    if (entities.length)
      this.add({ op: 'merge_entities', entities }, 'entities');
  }
  relationships(
    relationships: z.output<
      typeof UpsertRelationshipsInputSchema
    >['relationships'],
  ) {
    if (relationships.length)
      this.add({ op: 'merge_relationships', relationships }, 'relationships');
  }
  rules({
    upsert,
    removeIds,
    cascade,
  }: z.output<typeof MutateRulesInputSchema>) {
    upsert?.forEach((item, i) => {
      const path = `upsert.${i}`;
      if (!('ruleId' in item)) {
        this.add({ op: 'merge_rule', ...item }, path);
        return;
      }
      this.add({ op: 'patch_rule', ref: item.ruleId, patch: item.patch }, path);
    });
    removeIds?.forEach((ref, i) =>
      this.add({ op: 'delete_rule', ref, cascade }, `removeIds.${i}`),
    );
  }
}

export function planStories(
  plan: OperatorPlan,
  input: z.output<typeof UpsertStoriesInputSchema>,
) {
  input.stories?.forEach((item, index) => {
    const path = `stories.${index}`;
    if (item.kind === 'domain')
      plan.add({ op: 'domain_story', story: item.story }, path);
    else if (item.kind === 'read')
      plan.add({ op: 'read_story', story: item.story }, path);
    else if (item.story)
      plan.add(
        {
          op: 'story',
          story: item.forkFrom
            ? {
                ...item.story,
                kind: 'breach_branch',
                forkedFrom: item.forkFrom,
              }
            : item.story,
        },
        path,
      );
    else {
      const { storyId, cast, storytelling, steps } = item;
      // The schema enforces the full-story/edit and replace/merge exclusions.
      plan.add(
        {
          op: 'edit_story',
          storyId,
          cast,
          storytelling,
          steps,
        } as Extract<ChangeCommand, { op: 'edit_story' }>,
        path,
      );
    }
  });
  input.journeys?.forEach((journey, i) =>
    plan.add({ op: 'journey', journey }, `journeys.${i}`),
  );
  input.descriptions?.forEach((item, i) =>
    plan.add({ op: 'describe_flow', ...item }, `descriptions.${i}`),
  );
  if (input.assumptions?.length)
    plan.add(
      { op: 'record_assumptions', assumptions: input.assumptions },
      'assumptions',
    );
  if (input.disputePlaybacks?.length)
    plan.add(
      { op: 'upsert_dispute_playbacks', disputes: input.disputePlaybacks },
      'disputePlaybacks',
    );
}

export function planVariation(
  plan: OperatorPlan,
  {
    sourceStoryId,
    variationKind,
    title,
    description,
    story,
    journey,
  }: z.output<typeof operatorContracts.spawn_variation_story.inputSchema>,
  model: Readonly<DomainModelDocument>,
) {
  const source = model.stories.find(({ id }) => id === sourceStoryId);
  const context = model.entities.find(
    ({ id }) => id === story.primaryContextRef,
  );
  if (
    !source ||
    source.primaryContextRef === story.primaryContextRef ||
    context?.category !== 'context'
  )
    fail('operator.rejected', '第二例子须有独立上下文和有效的主线。');
  if (variationKind === 'pre_contract' && context.kind !== 'pre_contract')
    fail('operator.rejected', '签约前的第二例子需要一个协商渠道。');
  if (
    variationKind === 'roleify_and_invert_dependency' &&
    !journey?.roleBindings?.some(
      ({ providerStoryId }) => providerStoryId === story.id,
    )
  )
    fail('operator.rejected', '第二个履约方式须绑定到主线已有的接收环节。');
  if (model.stories.some((s) => s.id === story.id))
    fail('id.duplicate', `故事 ${story.id} 已存在。`);
  plan.add(
    {
      op: 'story',
      story: {
        ...story,
        title,
        description,
        tags: [
          ...new Set([...(story.tags ?? []), `variation:${sourceStoryId}`]),
        ],
      },
    },
    'story',
  );
  if (journey) plan.add({ op: 'journey', journey }, 'journey');
}
