import type { Position } from '@evidence/language';

import {
  AssumptionSchema,
  DisputePlaybackSchema,
  StoryInstanceOverridesSchema,
  StoryKindSchema,
  StoryProvenanceSchema,
  canonicalStepRef,
  equalJsonData,
  type DomainStoryAST,
  type RuleCounterexample,
  type FulfillmentStory,
} from '@evidence/schema';
import { VariationKindSchema } from '@evidence/model-core/change-plan';
import { isStoryCaller, type PlanBuilder } from '@evidence/model-core/planning';
import { origin, reject } from './diagnostics.js';
import {
  changeSourceStep,
  deniedActors,
  inputEntity,
  localBinding,
  selectSourceStep,
  sourceArities,
  sourceCall,
  storyInputs,
  uses,
} from './storySources.js';
import {
  changeValues,
  clock,
  entityAt,
  factId,
  fieldName,
  json,
  list,
  record,
  text,
  values,
  type Call,
  type Value,
} from './values.js';

type FulfillmentRef = { tag: 'story'; id: string };
type AssemblyRef = { tag: 'journey'; id: string };
type Instance = {
  tag: 'story-instance';
  provider: string;
  owner: string;
  prefix: string;
  through?: string;
};
type Step = {
  tag: 'step';
  story: string;
  id: string;
  instance?: Instance;
  input?: true;
};
export type CompositionValue =
  | FulfillmentRef
  | AssemblyRef
  | Instance
  | Step
  | { tag: 'counterexample'; example: RuleCounterexample; subjectRef: string };

const arities = {
  ...sourceArities,
  FulfillmentStory: 2,
  FindFulfillmentStory: 1,
  AssembleBusinessStory: 2,
  FindAssembly: 1,
  Perform: 3,
  Expose: 2,
  Use: 3,
  Step: 2,
  Input: 3,
  ChangeStep: 2,
  RemoveStep: 1,
  Reorder: 2,
  Assume: 2,
  Counterexample: 2,
  Dispute: 2,
  Variation: 3,
  InvertDependency: 3,
} as const;
export const compositionArity = (name: string): number | undefined =>
  Object.hasOwn(arities, name)
    ? arities[name as keyof typeof arities]
    : undefined;

function tagged<T extends CompositionValue['tag']>(
  at: Position,
  value: Value | undefined,
  tag: T,
) {
  if (typeof value !== 'object' || value.tag !== tag) {
    const expected =
      tag === 'story'
        ? '履约故事'
        : tag === 'journey'
          ? '业务故事装配'
          : '履约出具步骤';
    reject(at, `type.${tag}`, `需要${expected}引用。`);
  }
  return value as Extract<CompositionValue, { tag: T }>;
}
function provenance(at: Position, value: Value | undefined) {
  if (value === undefined) return;
  const result = StoryProvenanceSchema.safeParse(value);
  if (!result.success)
    reject(at, 'story.provenance', '模拟样例请标注 provenance: "simulation"。');
  return result.data;
}

/** Object references are resolved by the model session, not by the EML program. */
export class Composition {
  private readonly flows;
  constructor(
    private readonly plan: PlanBuilder,
    at: Position,
  ) {
    this.flows = plan.flows(origin(at));
  }
  resolve(at: Position, kind: 'story' | 'journey', id: string): Value {
    if (kind === 'story') {
      if (this.flows.source('business_story', id))
        return { tag: 'business-story', id };
      if (this.flows.source('domain_story', id))
        return { tag: 'domain-story', id };
    }
    this.flows.resolve(origin(at), kind, id);
    return { tag: kind, id };
  }
  private fulfillment(at: Position, id: string) {
    return (
      this.flows.source('fulfillment_story', id) ??
      reject(at, 'flow.notFound', '找不到此履约故事。')
    );
  }
  private story(at: Position, value: Value | undefined) {
    const ref = tagged(at, value, 'story');
    return this.requireStory(at, ref.id);
  }
  private requireStory(at: Position, id: string) {
    return (
      this.flows.story(id) ?? reject(at, 'flow.notFound', '找不到此故事。')
    );
  }
  private authored(at: Position, ref: Step) {
    const model = this.story(at, { tag: 'story', id: ref.story });
    const step = model.steps.find(({ id }) => id === ref.id);
    if (!step)
      reject(
        at,
        'story.stepNotFound',
        `「${model.title}」找不到原步骤 ${ref.id}。`,
        model.steps.map(({ id }) => id),
      );
    return step;
  }
  private select(
    at: Position,
    ref: FulfillmentRef | Instance,
    id: string,
  ): Value {
    const story = ref.tag === 'story' ? ref.id : ref.provider;
    if (
      ref.tag === 'story' &&
      this.flows
        .source('fulfillment_story', story)
        ?.steps.some((step) => step.id === id && step.operation !== 'issue')
    )
      return { tag: 'source-step', kind: 'fulfillment_story', story, id };
    const step: Step = {
      tag: 'step',
      story,
      id,
      ...(ref.tag === 'story-instance' && { instance: ref }),
    };
    const source = this.authored(at, step);
    if (
      ref.tag === 'story-instance' &&
      ref.through &&
      source.sequence > this.authored(at, { ...step, id: ref.through }).sequence
    )
      reject(at, 'story.prefix', `步骤 ${id} 不在所选前置实例的范围内。`);
    return step;
  }
  private reference(at: Position, story: DomainStoryAST, value: Value): string {
    if (
      typeof value === 'string' ||
      (typeof value === 'object' && value.tag === 'source-step')
    ) {
      const source = this.fulfillment(at, story.id);
      const alias = localBinding(at, source, value);
      if (!alias.startsWith('input.')) return alias;
      const name = alias.slice('input.'.length);
      return (
        story.inputs?.find((input) => (input.sourceId ?? input.id) === name)
          ?.id ?? reject(at, 'story.binding', `找不到履约输入 ${name}。`)
      );
    }
    const ref = tagged(at, value, 'step');
    if (!ref.input) this.authored(at, ref);
    const instance = ref.instance;
    if (
      instance?.owner === story.id &&
      story.prerequisites?.some(
        (edge) => (edge.alias ?? edge.storyId) === instance.prefix,
      )
    )
      return canonicalStepRef(instance.prefix, ref.id);
    if (!ref.instance && ref.story === story.id) return ref.id;
    if (
      !ref.instance &&
      story.forkedFrom?.storyId === ref.story &&
      !ref.input &&
      this.authored(at, ref).sequence <=
        this.authored(at, { ...ref, id: story.forkedFrom.stepId }).sequence
    )
      return canonicalStepRef(ref.story, ref.id);
    reject(
      at,
      'story.dependency',
      `请先将 ${ref.story} 声明为「${story.title}」的前置实例，再引用该实例输出。`,
    );
  }
  private flow(at: Position, value: Value | undefined) {
    if (
      typeof value !== 'object' ||
      (value.tag !== 'story' && value.tag !== 'journey')
    )
      reject(at, 'type.flow', '需要履约故事或业务故事装配引用。');
    return value;
  }
  private reviewTarget(at: Position, value: Value | undefined) {
    if (typeof value === 'object' && value.tag === 'story')
      return { storyId: this.story(at, value).id };
    const step = tagged(at, value, 'step');
    this.anchor(at, step, step.story);
    return { storyId: step.story, stepId: step.id };
  }
  field(at: Position, value: Value, name: string): Value | undefined {
    if (typeof value !== 'object') return;
    if (value.tag === 'domain-story')
      return selectSourceStep(
        this.flows,
        at,
        value.id,
        'domain_story',
        fieldName(at, name),
      );
    if (value.tag === 'story' || value.tag === 'story-instance')
      return this.select(at, value, fieldName(at, name));
    if (value.tag === 'step') {
      const step = this.authored(at, value);
      const owner = this.plan.resolve(origin(at), step.workObjectRef);
      const normalized = fieldName(at, name);
      const attribute = owner.attributes?.find(
        (attr) => attr.name === normalized,
      );
      if (!attribute)
        reject(
          at,
          'field.unknown',
          `「${owner.label}」没有字段 ${name}。`,
          owner.attributes?.map((attr) => attr.name),
        );
      return { tag: 'field', owner, attribute };
    }
    return undefined;
  }
  call(at: Call, args: Value[]): Value {
    const [a, b, c] = args;
    if (Object.hasOwn(sourceArities, at.name))
      return sourceCall(this.flows, at, args);
    switch (at.name) {
      case 'Remove': {
        const flow = this.flow(at, a);
        this.plan.remove(origin(at), flow.tag, flow.id);
        return { tag: 'effect' };
      }
      case 'Change': {
        const flow = this.flow(at, a);
        const title = text(at, record(at, b, ['label']).get('label'));
        this.flows.rename(origin(at), flow.tag, flow.id, title);
        return flow;
      }
      case 'Assume': {
        const options = record(at, b, [
          'impact',
          'category',
          'summary',
          'rationale',
          'currentChoice',
          'alternatives',
        ]);
        const targets =
          typeof a === 'object' && a.tag === 'list' ? a.items : [a];
        const checked = AssumptionSchema.safeParse({
          ...Object.fromEntries(
            [...options].map(([key, value]) => [key, json(at, value)]),
          ),
          type: 'assumption',
          id: 'pending',
          status: 'ai_assumed',
          targetRefs: targets.map((target) => this.reviewTarget(at, target)),
        });
        if (!checked.success)
          reject(
            at,
            'assumption.invalid',
            checked.error.issues.map(({ message }) => message).join(' '),
          );
        const {
          type,
          category,
          impact,
          summary,
          rationale,
          currentChoice,
          alternatives,
          targetRefs,
        } = checked.data;
        this.plan.recordAssumption(origin(at), {
          type,
          category,
          impact,
          summary,
          rationale,
          currentChoice,
          alternatives,
          targetRefs,
        });
        return { tag: 'effect' };
      }
      case 'Counterexample': {
        const [stepAt = at, optionsAt = at] = at.args;
        const ref = tagged(stepAt, a, 'step');
        if (ref.instance || ref.input)
          reject(stepAt, 'rule.counterexample.step', '需要原故事的业务步骤。');
        const step = this.authored(stepAt, ref);
        const story = this.requireStory(stepAt, ref.story);
        const evidence = this.plan.resolve(origin(stepAt), step.workObjectRef);
        const options = record(optionsAt, b, [
          'id',
          'title',
          'inputs',
          'basedOn',
        ]);
        const inputs = options.get('inputs');
        const basedOn = options.get('basedOn');
        return {
          tag: 'counterexample',
          subjectRef: evidence.id,
          example: {
            id: factId(optionsAt, options.get('id')),
            title: text(optionsAt, options.get('title')),
            storyId: story.id,
            atStepId: step.id,
            ...(inputs !== undefined && {
              inputs: values(optionsAt, inputs, evidence),
            }),
            ...(basedOn !== undefined && {
              basedOn: list(optionsAt, basedOn).map((item) =>
                this.reference(optionsAt, story, item),
              ),
            }),
          },
        };
      }
      case 'Dispute': {
        const step = tagged(at, a, 'step');
        const targetStepRef = this.reviewTarget(at, step);
        const options = record(at, b, [
          'title',
          'challengerRole',
          'claim',
          'field',
          'evidence',
          'verdict',
          'suggestedGapFix',
        ]);
        const proofField = (ref: Step, value: Value | undefined) => {
          const name = text(at, value);
          if (name === 'asOf') return name;
          const field = fieldName(at, name);
          const owner = this.plan.resolve(
            origin(at),
            this.authored(at, ref).workObjectRef,
          );
          if (!owner.attributes?.some(({ name }) => name === field))
            reject(
              at,
              'field.unknown',
              `「${owner.label}」没有字段 ${name}。`,
              owner.attributes?.map(({ name }) => name),
            );
          return field;
        };
        const evidenceChain = list(at, options.get('evidence')).map((item) => {
          const evidence = record(at, item, [
            'step',
            'evidenceLabel',
            'field',
            'explanation',
          ]);
          const proof = tagged(at, evidence.get('step'), 'step');
          return {
            stepRef: this.reviewTarget(at, proof),
            evidenceLabel: text(at, evidence.get('evidenceLabel')),
            proofField: proofField(proof, evidence.get('field')),
            explanation: text(at, evidence.get('explanation')),
          };
        });
        const checked = DisputePlaybackSchema.safeParse({
          type: 'dispute_playback',
          id: 'pending',
          status: 'pending_review',
          title: options.get('title'),
          challengerRole: options.get('challengerRole'),
          claim: options.get('claim'),
          verdict: options.get('verdict'),
          suggestedGapFix: options.get('suggestedGapFix'),
          evidenceChain,
          fieldTarget: {
            targetStepRef,
            fieldName: proofField(step, options.get('field')),
          },
        });
        if (!checked.success)
          reject(
            at,
            'dispute.invalid',
            checked.error.issues.map(({ message }) => message).join(' '),
          );
        const {
          type,
          title,
          challengerRole,
          claim,
          fieldTarget,
          evidenceChain: chain,
          verdict,
          suggestedGapFix,
        } = checked.data;
        this.plan.recordDispute(origin(at), {
          type,
          title,
          challengerRole,
          claim,
          fieldTarget,
          evidenceChain: chain,
          verdict,
          ...(suggestedGapFix !== undefined && { suggestedGapFix }),
        });
        return { tag: 'effect' };
      }
      case 'FindFulfillmentStory':
        return {
          tag: 'story',
          id: this.flows.find(origin(at), 'story', text(at, a)).id,
        };
      case 'FindAssembly':
        return {
          tag: 'journey',
          id: this.flows.find(origin(at), 'journey', text(at, a)).id,
        };
      case 'FulfillmentStory': {
        const title = text(at, a);
        const options = record(at, b, [
          'context',
          'kind',
          'fork',
          'asOf',
          'provenance',
          'inputs',
        ]);
        if (options.get('provenance') !== 'simulation')
          reject(
            at,
            'story.provenance',
            '模拟故事请标注 provenance: "simulation"。',
          );
        const context = entityAt(at, options.get('context'), 'context');
        if (context.kind !== 'contract' && context.kind !== 'pre_contract')
          reject(at, 'story.context', '履约故事需要合约或签约前上下文。');
        const id = this.flows.newSourceId(
          origin(at),
          'fulfillment_story',
          title,
        );
        const rawFork = options.get('fork');
        const kind = StoryKindSchema.safeParse(
          options.get('kind') ??
            (rawFork === undefined ? 'primary' : 'breach_branch'),
        );
        if (
          !kind.success ||
          (kind.data === 'breach_branch') !== (rawFork !== undefined)
        )
          reject(
            at,
            'story.kind',
            '仅违约分支需要明确的分叉原步骤。',
            StoryKindSchema.options,
          );
        const asOf = clock(at, options.get('asOf'));
        if (asOf && rawFork === undefined)
          reject(at, 'story.fork', '分叉时点需要明确的原步骤。');
        const source =
          rawFork === undefined ? undefined : tagged(at, rawFork, 'step');
        if (source) this.anchor(at, source, source.story);
        this.flows.saveSource(origin(at), {
          type: 'fulfillment_story',
          id,
          title,
          kind: kind.data,
          provenance: 'simulation',
          contextRef: context.id,
          inputs: storyInputs(at, options),
          steps: [],
          ...(source && {
            forkedFrom: {
              storyId: source.story,
              stepId: source.id,
              ...(asOf !== undefined && { asOf }),
            },
          }),
        });
        return { tag: 'story', id };
      }
      case 'AssembleBusinessStory': {
        const title = text(at, a);
        const root = this.story(at, b);
        const id = this.flows.newId(origin(at), 'journey', title);
        this.flows.saveJourney(origin(at), {
          type: 'journey',
          id,
          title,
          rootStoryId: root.id,
          prerequisiteBindings: [],
          roleBindings: [],
        });

        return { tag: 'journey', id };
      }
      case 'Step': {
        if (typeof a === 'object' && a.tag === 'domain-story')
          return selectSourceStep(
            this.flows,
            at,
            a.id,
            'domain_story',
            factId(at, b),
          );
        const ref =
          typeof a === 'object' && a.tag === 'story-instance'
            ? a
            : tagged(at, a, 'story');
        return this.select(at, ref, factId(at, b));
      }
      case 'Input': {
        if (
          typeof a === 'object' &&
          (a.tag === 'domain-story' || a.tag === 'business-story')
        )
          return sourceCall(this.flows, at, args);
        const story = this.story(at, a);
        const id = factId(at, b);
        this.freshFact(at, story, id);
        const entityRef = inputEntity(at, c);
        const source = this.fulfillment(at, story.id);
        this.flows.saveSource(origin(at), {
          ...source,
          inputs: { ...source.inputs, [id]: entityRef },
        });
        return { tag: 'step', story: story.id, id, input: true };
      }
      case 'Perform': {
        const story = this.story(at, a);
        const evidence = entityAt(at, b);
        if (
          evidence.category !== 'evidence' &&
          !(evidence.category === 'role' && evidence.kind === 'evidence')
        )
          reject(at, 'story.workObject', '步骤需要凭证定义或凭证角色槽。');
        const options = record(at, c, [
          'id',
          'actor',
          'activity',
          'narration',
          'target',
          'asOf',
          'basedOn',
          'values',
          'uses',
          'deniedActors',
          'provenance',
        ]);
        const sampleProvenance = provenance(at, options.get('provenance'));
        const id = factId(at, options.get('id'));
        this.freshFact(at, story, id);
        const source = this.fulfillment(at, story.id);
        const basedOn = options.has('basedOn')
          ? list(at, options.get('basedOn')).map((ref) => {
              const key = this.reference(at, story, ref);
              const input = story.inputs?.find((slot) => slot.id === key);
              return input ? `input.${input.sourceId ?? input.id}` : key;
            })
          : [];
        if (new Set(basedOn).size !== basedOn.length)
          reject(at, 'story.dependency', '不能重复绑定同一个步骤来源。');
        const actor = entityAt(at, options.get('actor'), 'role');
        if (!isStoryCaller(actor, evidence))
          reject(
            at,
            'story.reference',
            `「${actor.label}」不能签发「${evidence.label}」。请用当事方角色或本确认声明的第三方回调；计算结果用 CapabilityOutput 写入凭证字段，不能代替履约确认。`,
          );
        const actorRef = actor.id;
        const step: FulfillmentStory['steps'][number] = {
          operation: 'issue',
          id,
          sequence:
            story.steps.reduce(
              (last, item) => Math.max(last, item.sequence),
              0,
            ) + 1,
          actorRef,
          activity: text(at, options.get('activity')),
          ...(options.has('deniedActors') && {
            deniedActorRefs: deniedActors(at, options, actorRef, {
              issuance: evidence,
            }),
          }),
          ...(options.has('uses') && {
            uses: uses(at, source, options),
          }),
          ...(options.has('narration') && {
            narration: text(at, options.get('narration')),
          }),
          evidenceRef: evidence.id,
          basedOn,
          values: values(at, options.get('values'), evidence),
          ...(sampleProvenance && { provenance: sampleProvenance }),
          ...(options.has('asOf') && { asOf: clock(at, options.get('asOf')) }),
          ...(options.has('target') && {
            targetActorRef: entityAt(at, options.get('target'), 'role').id,
          }),
        };
        this.flows.saveSource(
          origin(at),
          { ...source, steps: [...source.steps, step] },
          id,
        );
        return { tag: 'step', story: story.id, id };
      }
      case 'Expose': {
        const story = this.story(at, a);
        const fields = record(at, b);
        if (!fields.size)
          reject(at, 'story.expose', '需要至少一个已知的步骤输出。');
        for (const [name, value] of fields) {
          const ref = tagged(at, value, 'step');
          if (this.anchor(at, ref, story.id) !== fieldName(at, name))
            reject(
              at,
              'story.expose',
              '公开结果名必须指向一个同名稳定步骤，重开后才能解析。',
              [ref.id],
            );
        }
        return { tag: 'record', fields };
      }
      case 'Use':
        return this.use(at, a, this.story(at, b), record(at, c));
      case 'Variation': {
        const source = this.story(at, a);
        const story = this.story(at, b);
        const options = record(at, c, ['kind', 'assembly']);
        const kind = VariationKindSchema.optional().safeParse(
          options.get('kind'),
        );
        if (!kind.success)
          reject(
            at,
            'story.variationKind',
            '第二例子的变化类型无效。',
            VariationKindSchema.options,
          );
        const assembly = options.has('assembly')
          ? tagged(at, options.get('assembly'), 'journey')
          : undefined;
        this.plan.spawnVariation(origin(at), {
          op: 'spawn_variation',
          sourceStoryId: source.id,
          storyId: story.id,
          ...(kind.data && { variationKind: kind.data }),
          ...(assembly && { journeyId: assembly.id }),
        });
        return { tag: 'effect' };
      }
      case 'InvertDependency': {
        const target = entityAt(at, a, 'evidence');
        const provider = entityAt(at, b, 'evidence');
        const mode = record(at, c).get('mode');
        if (mode !== 'auto' && mode !== 'reuse' && mode !== 'create')
          reject(at, 'roleify.socket', '指定角色的创建或复用方式。', [
            'auto',
            'reuse',
            'create',
          ]);
        const options = record(
          at,
          c,
          mode === 'reuse'
            ? ['mode', 'role']
            : mode === 'create'
              ? ['mode', 'label']
              : ['mode'],
        );
        const socket =
          mode === 'reuse'
            ? ({
                mode,
                ref: entityAt(at, options.get('role'), 'role', 'evidence').id,
              } as const)
            : mode === 'create'
              ? ({ mode, label: text(at, options.get('label')) } as const)
              : ({ mode } as const);
        this.plan.invertDependency(origin(at), {
          op: 'invert_dependency',
          targetConfirmationRef: target.id,
          providerConfirmationRef: provider.id,
          socket,
        });
        return { tag: 'effect' };
      }
      case 'ChangeStep':
      case 'RemoveStep': {
        if (typeof a === 'object' && a.tag === 'source-step')
          return changeSourceStep(this.flows, this.plan, at, a, b);
        const ref = tagged(at, a, 'step');
        const id = this.anchor(at, ref, ref.story);
        const story = this.fulfillment(at, ref.story);
        const index = story.steps.findIndex((step) => step.id === id);
        const old = story.steps[index];
        if (old.operation !== 'issue')
          reject(at, 'story.anchor', '需要履约出具步骤。');
        if (at.name === 'RemoveStep')
          this.flows.saveSource(origin(at), {
            ...story,
            steps: story.steps.toSpliced(index, 1),
          });
        else {
          const options = record(at, b, [
            'asOf',
            'values',
            'remove',
            'activity',
            'narration',
            'uses',
            'deniedActors',
          ]);
          const next = {
            ...old,
            ...(options.has('deniedActors') && {
              deniedActorRefs: deniedActors(at, options, old.actorRef, {
                issuance: this.plan.resolve(origin(at), old.evidenceRef),
              }),
            }),
            ...(options.has('activity') && {
              activity: text(at, options.get('activity')),
            }),
            ...(options.has('narration') && {
              narration: text(at, options.get('narration')),
            }),
            ...((options.has('values') || options.has('remove')) && {
              values: changeValues(
                at,
                options,
                this.plan.resolve(origin(at), old.evidenceRef),
                old.values,
              ),
            }),
          };
          if (options.has('asOf')) next.asOf = clock(at, options.get('asOf'));
          if (options.has('uses')) next.uses = uses(at, story, options, index);
          if (!equalJsonData(old, next))
            this.flows.saveSource(
              origin(at),
              { ...story, steps: story.steps.with(index, next) },
              id,
            );
        }
        return { tag: 'effect' };
      }
      case 'Reorder': {
        const story = this.story(at, a);
        const ids = list(at, b).map((value) =>
          this.anchor(at, tagged(at, value, 'step'), story.id),
        );
        if (
          ids.length !== story.steps.length ||
          new Set(ids).size !== ids.length
        )
          reject(at, 'story.order', '顺序必须恰好包含故事的每个原步骤一次。');
        const source = this.fulfillment(at, story.id);
        const issues = new Map(
          source.steps
            .filter((s) => s.operation === 'issue')
            .map((s) => [s.id, s]),
        );
        let sequence = 0;
        // Queries occupy source positions of their own; reorder only issue slots.
        const steps = source.steps.map((step) =>
          step.operation === 'issue'
            ? { ...issues.get(ids[sequence])!, sequence: ++sequence }
            : step,
        );
        if (!equalJsonData(source.steps, steps))
          this.flows.saveSource(origin(at), { ...source, steps });
        return { tag: 'effect' };
      }
      default:
        return reject(at, 'builtin.unknown', `未知组合操作 ${at.name}。`);
    }
  }
  private freshFact(at: Position, story: DomainStoryAST, id: string) {
    if (
      id.startsWith('input.') ||
      story.inputs?.some((input) => input.sourceId === id) ||
      [story.steps, story.inputs, story.fixtures].some((facts) =>
        facts?.some((fact) => fact.id === id),
      ) ||
      this.flows
        .source('fulfillment_story', story.id)
        ?.steps.some((step) => step.operation !== 'issue' && step.id === id)
    )
      reject(at, 'story.duplicate', `「${story.title}」已使用 ${id}。`);
  }
  private anchor(at: Position, ref: Step, story: string) {
    if (ref.instance || ref.input || ref.story !== story)
      reject(
        at,
        'story.anchor',
        '锚点必须是所选故事的原步骤，不是委托调用或输入槽。',
      );
    return this.authored(at, ref).id;
  }
  private use(
    at: Position,
    consumer: Value,
    provider: DomainStoryAST,
    options: Map<string, Value>,
  ): Value {
    const throughValue = options.get('through');
    const through =
      throughValue === undefined
        ? undefined
        : this.anchor(at, tagged(at, throughValue, 'step'), provider.id);
    const check = (allowed: readonly string[]) => {
      for (const key of options.keys())
        if (!allowed.includes(key))
          reject(at, 'field.unknown', `不支持绑定参数 ${key}。`, [...allowed]);
    };
    if (typeof consumer === 'object' && consumer.tag === 'story') {
      check(['as', 'through']);
      const story = this.story(at, consumer);
      const alias = options.has('as')
        ? factId(at, options.get('as'))
        : undefined;
      const prefix = alias ?? provider.id;
      if (prefix === story.id || prefix === story.forkedFrom?.storyId)
        reject(at, 'story.binding', `保留的前置实例名 ${prefix}。`);
      const current = story.prerequisites?.find(
        (edge) => (edge.alias ?? edge.storyId) === prefix,
      );
      const instance: Instance = {
        tag: 'story-instance',
        provider: provider.id,
        owner: story.id,
        prefix,
        through,
      };
      if (current) {
        if (current.storyId !== provider.id || current.stepId !== through)
          reject(at, 'story.binding', `前置实例 ${prefix} 已绑定其他原件。`);
        return instance;
      }
      const seen = new Set([provider.id]);
      for (const id of seen) {
        if (id === story.id)
          reject(at, 'story.cycle', '故事前置依赖不能引用自己或形成环。');
        const node = this.flows.story(id);
        for (const edge of node?.prerequisites ?? []) seen.add(edge.storyId);
        if (node?.forkedFrom) seen.add(node.forkedFrom.storyId);
      }
      const edge = {
        storyId: provider.id,
        ...(alias && { alias }),
        ...(through && { stepId: through }),
      };
      this.flows.saveSource(origin(at), {
        ...this.fulfillment(at, story.id),
        prerequisites: [...(story.prerequisites ?? []), edge],
      });
      return instance;
    }
    const journey =
      this.flows.journey(tagged(at, consumer, 'journey').id) ??
      reject(at, 'flow.notFound', '找不到此业务故事装配。');
    const root = this.requireStory(at, journey.rootStoryId);
    if (options.has('slot')) {
      check(['slot', 'through', 'as', 'inputs']);
      const slot = tagged(at, options.get('slot'), 'step');
      const target = this.authored(at, slot);
      const role = this.plan.resolve(origin(at), target.workObjectRef);
      if (role.category !== 'role' || role.kind !== 'evidence')
        reject(at, 'story.slot', `「${role.label}」不是凭证角色槽。`);
      const candidates = provider.steps.filter((step) =>
        this.plan.linked(step.workObjectRef, 'plays_role', role.id),
      );
      if (!through || !candidates.some(({ id }) => id === through))
        reject(
          at,
          'story.return',
          `「${provider.title}」必须返回实际承担「${role.label}」的凭证。`,
          candidates.map(({ id }) => id),
          candidates.length > 1,
        );
      const slotStepRef = canonicalStepRef(
        slot.story,
        this.anchor(at, slot, slot.story),
      );
      if (
        journey.roleBindings.some(
          (entry) =>
            canonicalStepRef(root.id, entry.slotStepRef) === slotStepRef,
        )
      )
        reject(at, 'story.binding', `凭证槽 ${slotStepRef} 已有绑定。`);
      const bound = new Map<string, string>();
      if (options.has('inputs')) {
        for (const [selector, value] of record(at, options.get('inputs'))) {
          const name = fieldName(at, selector);
          const input = provider.inputs?.find(
            (slot) => (slot.sourceId ?? slot.id) === name,
          );
          if (!input)
            reject(
              at,
              'story.slotInput',
              `提供方没有输入槽 ${name}。`,
              provider.inputs?.map((slot) => slot.sourceId ?? slot.id),
            );
          if (bound.has(input.id))
            reject(at, 'story.slotInput', `重复绑定提供方输入槽 ${name}。`);
          const source = tagged(at, value, 'step');
          const sourceRef = source.input
            ? this.flows
                .story(source.story)
                ?.inputs?.find(({ id }) => id === source.id)?.entityRef
            : this.authored(at, source).workObjectRef;
          if (sourceRef !== input.entityRef)
            reject(
              at,
              'story.slotInput',
              `「${name}」需要「${this.plan.resolve(origin(at), input.entityRef).label}」原件。`,
            );
          bound.set(
            input.id,
            this.reference(at, this.requireStory(at, slot.story), source),
          );
        }
      }
      const absent = provider.inputs?.filter(({ id }) => !bound.has(id));
      if (absent?.length)
        reject(
          at,
          'story.slotInput',
          '还缺少提供方的输入原件。',
          absent.map(
            ({ id, sourceId, entityRef }) =>
              `${sourceId ?? id}: ${this.plan.resolve(origin(at), entityRef).label}`,
          ),
        );
      const alias = options.has('as')
        ? factId(at, options.get('as'))
        : undefined;
      this.flows.saveJourney(origin(at), {
        ...journey,
        roleBindings: [
          ...journey.roleBindings,
          {
            slotStepRef,
            providerStoryId: provider.id,
            returnStepId: through,
            inputBindings: Object.fromEntries(bound),
            ...(alias !== undefined && { alias }),
          },
        ],
      });
    } else {
      check(['at', 'through', 'overrides']);
      const targetRef = factId(at, options.get('at'));
      const edge = root.prerequisites?.find(
        (item) => (item.alias ?? item.storyId) === targetRef,
      );
      if (!edge)
        reject(
          at,
          'story.prerequisite',
          `「${root.title}」没有前置槽 ${targetRef}。`,
          root.prerequisites?.map((item) => item.alias ?? item.storyId),
        );
      if (
        journey.prerequisiteBindings.some(
          (item) =>
            canonicalStepRef(root.id, item.targetRef) ===
            canonicalStepRef(root.id, targetRef),
        )
      )
        reject(at, 'story.binding', `前置槽 ${targetRef} 已有绑定。`);
      const expected =
        edge.stepId === undefined
          ? undefined
          : this.requireStory(at, edge.storyId).steps.find(
              (step) => step.id === edge.stepId,
            );
      const actual = provider.steps.find(
        ({ id }) => id === (through ?? expected?.id),
      );
      if (expected && actual?.workObjectRef !== expected.workObjectRef)
        reject(
          at,
          'story.prerequisite',
          `此槽需要「${this.plan.resolve(origin(at), expected.workObjectRef).label}」的真实步骤。`,
          provider.steps
            .filter((step) => step.workObjectRef === expected.workObjectRef)
            .map(({ id }) => id),
        );
      const raw = options.get('overrides');
      let instanceOverrides;
      if (raw !== undefined) {
        const fields = record(at, raw, ['timeShift', 'label', 'steps']);
        const steps = fields.get('steps');
        const parsed = StoryInstanceOverridesSchema.safeParse({
          ...(fields.has('timeShift') && {
            timeShift: text(at, fields.get('timeShift')),
          }),
          ...(fields.has('label') && { label: text(at, fields.get('label')) }),
          ...(steps !== undefined && {
            steps: Object.fromEntries(
              [...record(at, steps)].map(([selector, patch]) => {
                const id = fieldName(at, selector);
                const step = this.authored(at, {
                  tag: 'step',
                  story: provider.id,
                  id,
                });
                const fields = record(at, patch, ['asOf', 'values']);
                return [
                  id,
                  {
                    ...(fields.has('asOf') && {
                      asOf: clock(at, fields.get('asOf')),
                    }),
                    ...(fields.has('values') && {
                      values: values(
                        at,
                        fields.get('values'),
                        this.plan.resolve(origin(at), step.workObjectRef),
                      ),
                    }),
                  },
                ];
              }),
            ),
          }),
        });
        if (!parsed.success)
          reject(at, 'story.overrides', parsed.error.issues[0].message);
        instanceOverrides = parsed.data;
      }
      this.flows.saveJourney(origin(at), {
        ...journey,
        prerequisiteBindings: [
          ...journey.prerequisiteBindings,
          {
            targetRef,
            providerStoryId: provider.id,
            ...(through !== undefined && { stepId: through }),
            ...(instanceOverrides !== undefined && { instanceOverrides }),
          },
        ],
      });
    }

    return { tag: 'effect' };
  }
}
