import type { Position } from '@evidence/language';

import {
  AssumptionSchema,
  DisputePlaybackSchema,
  StoryInstanceOverridesSchema,
  StoryKindSchema,
  StoryProvenanceSchema,
  canonicalStepRef,
  equalJsonData,
  type Story,
  type StoryContent,
  type OperationStep,
  type RuleCounterexample,
} from '@evidence/schema';
import { VariationKindSchema } from '@evidence/model-core/change-plan';
import { type PlanBuilder } from '@evidence/model-core/planning';
import { origin, reject } from './diagnostics.js';
import {
  bindings,
  callBindings,
  content,
  inputEntity,
  insertionBoundary,
  localBinding,
  locate,
  operationByName,
  saveContent,
  writeOperation,
} from './storySources.js';
import {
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
  type Options,
  type Value,
} from './values.js';

type StoryRef = { tag: 'story'; id: string };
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
  output?: string;
};
export type CompositionValue =
  | StoryRef
  | Instance
  | Step
  | { tag: 'counterexample'; example: RuleCounterexample; subjectRef: string };

const arities = {
  Story: 2,
  FindStory: 1,
  Narrate: 2,
  Call: 3,
  Create: 3,
  Read: 3,
  Update: 3,
  Delete: 3,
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
    const expected = tag === 'story' ? '故事' : '故事步骤';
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
    const source = this.flows.source(id);
    if (!source || (kind === 'journey' && !source.composition))
      reject(at, 'reference.invalid', '找不到此模型中的故事。');
    return { tag: 'story', id };
  }
  private story(at: Position, value: Value | undefined) {
    return this.requireStory(at, tagged(at, value, 'story').id);
  }
  private requireStory(at: Position, id: string) {
    return (
      this.flows.source(id) ?? reject(at, 'flow.notFound', '找不到此故事。')
    );
  }
  private authored(at: Position, ref: Step) {
    const source = this.requireStory(at, ref.story);
    return (
      locate(source, ref.id)?.step ??
      reject(
        at,
        'story.stepNotFound',
        `「${source.title}」找不到原步骤 ${ref.id}。`,
        [...content(source)].map(({ id }) => id),
      )
    );
  }
  private operation(at: Position, ref: Step): OperationStep {
    const item = this.authored(at, ref);
    if (item.kind !== 'operation' || ref.input || ref.output)
      reject(at, 'story.anchor', '需要原故事的操作步骤。');
    return item;
  }
  private select(
    at: Position,
    ref: StoryRef | Instance | Step,
    id: string,
  ): Step {
    if (ref.tag === 'step') {
      const call = this.authored(at, ref);
      if (call.kind !== 'reference' || ref.input || ref.instance || ref.output)
        reject(at, 'story.anchor', '需要故事调用。');
      if (
        !operationByName(
          this.flows,
          at,
          this.requireStory(at, call.storyRef),
          id,
        )
      )
        reject(at, 'story.stepNotFound', `找不到调用输出 ${id}。`);
      return { ...ref, output: id };
    }
    const story = ref.tag === 'story' ? ref.id : ref.provider;
    const step: Step = {
      tag: 'step',
      story,
      id,
      ...(ref.tag === 'story-instance' && { instance: ref }),
    };
    this.authored(at, step);
    if (
      ref.tag === 'story-instance' &&
      ref.through &&
      !this.inPrefix(at, story, id, ref.through)
    )
      reject(at, 'story.prefix', `步骤 ${id} 不在所选前置实例的范围内。`);
    return step;
  }
  private inPrefix(at: Position, story: string, id: string, through: string) {
    for (const step of content(this.requireStory(at, story))) {
      if (step.id === id) return true;
      if (step.id === through) break;
    }
    return false;
  }
  private reference(
    at: Position,
    story: Story,
    value: Value,
    before?: string,
  ): string {
    if (
      typeof value === 'string' ||
      (typeof value === 'object' &&
        value.tag === 'step' &&
        !value.instance &&
        value.story === story.id)
    )
      return localBinding(this.flows, at, story, value, undefined, before);
    const ref = tagged(at, value, 'step');
    this.operation(at, ref);
    const instance = ref.instance;
    if (
      instance?.owner === story.id &&
      story.prerequisites?.some(
        (edge) => (edge.alias ?? edge.storyId) === instance.prefix,
      )
    )
      return canonicalStepRef(instance.prefix, ref.id);
    if (
      !instance &&
      story.forkedFrom?.storyId === ref.story &&
      this.inPrefix(at, ref.story, ref.id, story.forkedFrom.stepId)
    )
      return canonicalStepRef(ref.story, ref.id);
    reject(
      at,
      'story.dependency',
      `请先将 ${ref.story} 声明为「${story.title}」的前置实例，再引用该实例输出。`,
    );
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
    if (value.tag === 'story' || value.tag === 'story-instance')
      return this.select(at, value, fieldName(at, name));
    if (value.tag === 'step') {
      const step = this.authored(at, value);
      if (step.kind === 'reference')
        return this.select(at, value, fieldName(at, name));
      if (step.kind !== 'operation' || value.input)
        reject(at, 'story.anchor', '需要原故事的操作步骤。');
      const owner = this.plan.resolve(origin(at), step.objectRef);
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
    switch (at.name) {
      case 'Remove': {
        const flow = this.story(at, a);
        if (flow.provenance === 'record')
          reject(at, 'story.provenance', '不能用模拟草稿删除真实记录。');
        this.plan.remove(origin(at), 'story', flow.id);
        return { tag: 'effect' };
      }
      case 'Change': {
        const flow = this.story(at, a);
        const title = text(at, record(at, b, ['label']).get('label'));
        if (flow.title !== title) {
          const [first] = flow.scenes;
          // Only the implicit heading of a single operation group follows its name.
          const scenes =
            flow.scenes.length === 1 &&
            first?.id === 'main' &&
            first.title === flow.title &&
            first.steps.every((s) => s.kind === 'operation')
              ? [{ ...first, title }]
              : flow.scenes;
          this.flows.saveSource(origin(at), { ...flow, title, scenes });
        }
        return a;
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
        const step = this.operation(stepAt, ref);
        const story = this.requireStory(stepAt, ref.story);
        const evidence = this.plan.resolve(
          origin(stepAt),
          step.objectRef,
          'evidence',
        );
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
            this.operation(at, ref).objectRef,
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
      case 'FindStory':
        return {
          tag: 'story',
          id: this.flows.findSource(origin(at), text(at, a)).id,
        };
      case 'Story': {
        const title = text(at, a);
        const options: Options =
          b === undefined
            ? new Map()
            : record(at, b, [
                'context',
                'root',
                'kind',
                'fork',
                'asOf',
                'provenance',
                'inputs',
                'rootStory',
              ]);
        const context = options.has('context')
          ? entityAt(at, options.get('context'), 'context')
          : undefined;
        const root = options.has('root')
          ? entityAt(at, options.get('root'), 'participant')
          : undefined;
        if (
          root &&
          context &&
          (context.kind !== 'domain' || root.contextRef !== context.id)
        )
          reject(at, 'story.context', '根资源不属于所选领域上下文。');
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
        const fork =
          rawFork === undefined ? undefined : tagged(at, rawFork, 'step');
        if (fork) {
          this.anchor(at, fork, fork.story);
          const step = this.operation(at, fork);
          if (
            step.operation.action !== 'create' ||
            this.plan.resolve(origin(at), step.objectRef).category ===
              'participant'
          )
            reject(at, 'story.fork', '分叉必须指向原故事的凭证创建步骤。');
        }
        const id = this.flows.newSourceId(origin(at), title);
        const story: Story = {
          type: 'story',
          id,
          title,
          provenance: provenance(at, options.get('provenance')) ?? 'simulation',
          ...(context || root
            ? { contextRef: context?.id ?? root?.contextRef }
            : {}),
          ...(root && { rootEntityRef: root.id, origin: 'authored' }),
          ...(options.has('kind') || fork ? { kind: kind.data } : {}),
          ...(fork && {
            forkedFrom: {
              storyId: fork.story,
              stepId: fork.id,
              ...(asOf && { asOf }),
            },
          }),
          inputs: bindings(at, options.get('inputs'), (value) =>
            inputEntity(at, value),
          ),
          scenes: [],
        };
        if (options.has('rootStory')) {
          if (root || context || fork || options.has('kind'))
            reject(
              at,
              'story.composition',
              '装配通过 rootStory 指定根故事，不同时指定根资源、上下文或分支。',
            );
          const provider = this.story(at, options.get('rootStory'));
          const bound: [string, string][] = [];
          for (const [name, type] of Object.entries(provider.inputs)) {
            const key = `root.${name}`;
            story.inputs[key] = type;
            bound.push([name, `input.${key}`]);
          }
          story.composition = {
            rootStoryRef: provider.id,
            prerequisiteBindings: [],
            roleBindings: [],
          };
          story.scenes.push({
            id: 'root',
            title: provider.title,
            steps: [
              {
                kind: 'reference',
                id: 'root',
                storyRef: provider.id,
                bindings: Object.fromEntries(bound),
              },
            ],
          });
        }
        this.flows.saveSource(
          origin(at),
          story,
          story.composition ? 'root' : undefined,
        );
        return { tag: 'story', id };
      }
      case 'Step': {
        const ref =
          typeof a === 'object' &&
          (a.tag === 'story-instance' || a.tag === 'step')
            ? a
            : tagged(at, a, 'story');
        return this.select(at, ref, factId(at, b));
      }
      case 'Input': {
        const story = this.story(at, a);
        const id = factId(at, b);
        if (Object.hasOwn(story.inputs, id))
          reject(at, 'story.duplicate', `「${story.title}」已有输入 ${id}。`);
        this.flows.saveSource(origin(at), {
          ...story,
          inputs: { ...story.inputs, [id]: inputEntity(at, c) },
        });
        return { tag: 'step', story: story.id, id, input: true };
      }
      case 'Narrate':
      case 'Call': {
        const story = this.story(at, a);
        const narrative = at.name === 'Narrate';
        const options = narrative
          ? record(at, b, ['id', 'text', 'title', 'sectionId'])
          : record(at, c, [
              'id',
              'title',
              'sectionId',
              'bindings',
              'overrides',
            ]);
        const id = factId(at, options.get('id'));
        const old = locate(story, id)?.step;
        if (
          old?.kind === 'operation' ||
          (narrative && old?.kind === 'reference')
        )
          reject(at, 'story.scene', '不能用另一种步骤覆盖已有操作或调用。');
        if (narrative) {
          const body = text(at, options.get('text'));
          saveContent(
            this.flows,
            at,
            story,
            { kind: 'narrative', id, text: body },
            options,
            body,
          );
        } else {
          const provider = this.story(at, b);
          const seen = new Set([provider.id]);
          for (const next of seen) {
            if (next === story.id)
              reject(at, 'story.cycle', '故事调用不能形成环。');
            for (const step of content(this.requireStory(at, next)))
              if (step.kind === 'reference') seen.add(step.storyRef);
          }
          const reuse =
            old?.kind === 'reference' && old.storyRef === provider.id
              ? old
              : undefined;
          const overrides = options.has('overrides')
            ? this.overrides(at, provider, options.get('overrides')!)
            : reuse?.overrides;
          const step: StoryContent = {
            kind: 'reference',
            id,
            storyRef: provider.id,
            bindings:
              reuse && !options.has('bindings')
                ? reuse.bindings
                : callBindings(
                    this.flows,
                    at,
                    story,
                    provider,
                    options.get('bindings'),
                    insertionBoundary(story, at, options, id),
                  ),
            ...(overrides && { overrides }),
          };
          saveContent(this.flows, at, story, step, options, provider.title);
        }
        return { tag: 'step', story: story.id, id };
      }
      case 'Create':
      case 'Read':
      case 'Update':
      case 'Delete': {
        const story = this.story(at, a);
        return writeOperation(
          this.flows,
          this.plan,
          at,
          story,
          entityAt(at, b),
          c,
          (value, before) => this.reference(at, story, value, before),
        );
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
          ? this.story(at, options.get('assembly'))
          : undefined;
        if (assembly && !assembly.composition)
          reject(at, 'story.composition', '需要指定包含 rootStory 的故事。');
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
        const ref = tagged(at, a, 'step');
        this.anchor(at, ref, ref.story);
        const story = this.requireStory(at, ref.story);
        const { scene, index, step } = locate(story, ref.id)!;
        if (at.name === 'RemoveStep') {
          const i = story.scenes.indexOf(scene);
          const scenes =
            scene.steps.length === 1
              ? story.scenes.toSpliced(i, 1)
              : story.scenes.with(i, {
                  ...scene,
                  steps: scene.steps.toSpliced(index, 1),
                });
          this.flows.saveSource(origin(at), { ...story, scenes }, ref.id);
        } else if (step.kind === 'operation') {
          writeOperation(
            this.flows,
            this.plan,
            at,
            story,
            this.plan.resolve(origin(at), step.objectRef),
            b,
            (value, before) => this.reference(at, story, value, before),
            step,
          );
        } else if (step.kind === 'narrative') {
          const options = record(at, b, ['text', 'title']);
          saveContent(
            this.flows,
            at,
            story,
            {
              ...step,
              text: options.has('text')
                ? text(at, options.get('text'))
                : step.text,
            },
            options,
            scene.title,
          );
        } else {
          const options = record(at, b, ['title', 'bindings', 'overrides']);
          const provider = this.requireStory(at, step.storyRef);
          saveContent(
            this.flows,
            at,
            story,
            {
              ...step,
              ...(options.has('bindings') && {
                bindings: callBindings(
                  this.flows,
                  at,
                  story,
                  provider,
                  options.get('bindings'),
                  ref.id,
                ),
              }),
              ...(options.has('overrides') && {
                overrides: this.overrides(
                  at,
                  provider,
                  options.get('overrides')!,
                ),
              }),
            },
            options,
            scene.title,
          );
        }
        return { tag: 'effect' };
      }
      case 'Reorder': {
        const story = this.story(at, a);
        const ids = list(at, b).map((value) =>
          this.anchor(at, tagged(at, value, 'step'), story.id),
        );
        const ordered = [...content(story)];
        const issues = new Set(
          ordered.filter(
            (step) =>
              step.kind === 'operation' &&
              step.operation.action === 'create' &&
              this.plan.resolve(origin(at), step.objectRef).category !==
                'participant',
          ),
        );
        // Reordering just the issued facts leaves interleaved reads in their slots.
        const slots =
          ids.length === ordered.length
            ? ordered
            : ordered.filter((step) => issues.has(step));
        const steps = new Map(slots.map((step) => [step.id, step]));
        if (
          !ids.length ||
          ids.length !== slots.length ||
          new Set(ids).size !== ids.length ||
          ids.some((id) => !steps.has(id))
        )
          reject(at, 'story.order', '顺序必须恰好包含故事的每个原步骤一次。');
        let index = 0,
          sequence = 0;
        const scenes = story.scenes.map((scene) => ({
          ...scene,
          steps: scene.steps.map((item) => {
            if (!steps.has(item.id)) return item;
            const step = steps.get(ids[index++])!;
            return step.kind === 'operation' && issues.has(step)
              ? { ...step, sequence: ++sequence }
              : step;
          }),
        }));
        if (!equalJsonData(story.scenes, scenes))
          this.flows.saveSource(origin(at), { ...story, scenes });
        return { tag: 'effect' };
      }
      default:
        return reject(at, 'builtin.unknown', `未知组合操作 ${at.name}。`);
    }
  }
  private anchor(at: Position, ref: Step, story: string) {
    if (ref.instance || ref.input || ref.output || ref.story !== story)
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
    provider: Story,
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
    const story = this.story(at, consumer);
    const journey = story.composition;
    if (!journey) {
      check(['as', 'through']);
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
        const node = this.flows.source(id);
        for (const edge of node?.prerequisites ?? []) seen.add(edge.storyId);
        if (node?.forkedFrom) seen.add(node.forkedFrom.storyId);
      }
      const edge = {
        storyId: provider.id,
        ...(alias && { alias }),
        ...(through && { stepId: through }),
      };
      this.flows.saveSource(origin(at), {
        ...story,
        prerequisites: [...(story.prerequisites ?? []), edge],
      });
      return instance;
    }
    const root = this.requireStory(at, journey.rootStoryRef);
    const operations = [...content(provider)].filter(
      (step): step is OperationStep => step.kind === 'operation',
    );
    if (options.has('slot')) {
      check(['slot', 'through', 'as', 'inputs']);
      const slot = tagged(at, options.get('slot'), 'step');
      const target = this.operation(at, slot);
      const role = this.plan.resolve(origin(at), target.objectRef);
      if (role.category !== 'role' || role.kind !== 'evidence')
        reject(at, 'story.slot', `「${role.label}」不是凭证角色槽。`);
      const candidates = operations.filter(
        (step) =>
          step.operation.action === 'create' &&
          this.plan.linked(step.objectRef, 'plays_role', role.id),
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
        journey.roleBindings?.some(
          (entry) =>
            canonicalStepRef(root.id, entry.slotStepRef) === slotStepRef,
        )
      )
        reject(at, 'story.binding', `凭证槽 ${slotStepRef} 已有绑定。`);
      const bound = new Map<string, string>();
      if (options.has('inputs')) {
        for (const [selector, value] of record(at, options.get('inputs'))) {
          const name = fieldName(at, selector);
          if (!Object.hasOwn(provider.inputs, name))
            reject(
              at,
              'story.slotInput',
              `提供方没有输入槽 ${name}。`,
              Object.keys(provider.inputs),
            );
          if (bound.has(name))
            reject(at, 'story.slotInput', `重复绑定提供方输入槽 ${name}。`);
          const source = tagged(at, value, 'step');
          const caller = this.requireStory(at, slot.story);
          const sourceRef = source.input
            ? caller.inputs[source.id]
            : this.operation(at, source).objectRef;
          if (sourceRef !== provider.inputs[name])
            reject(
              at,
              'story.slotInput',
              `「${name}」需要「${this.plan.resolve(origin(at), provider.inputs[name]).label}」原件。`,
            );
          const key = this.reference(at, caller, source);
          bound.set(
            name,
            source.input && !locate(caller, source.id) ? source.id : key,
          );
        }
      }
      const absent = Object.keys(provider.inputs).filter(
        (name) => !bound.has(name),
      );
      if (absent.length)
        reject(
          at,
          'story.slotInput',
          '还缺少提供方的输入原件。',
          absent.map(
            (name) =>
              `${name}: ${this.plan.resolve(origin(at), provider.inputs[name]).label}`,
          ),
        );
      const alias = options.has('as')
        ? factId(at, options.get('as'))
        : undefined;
      this.flows.saveSource(origin(at), {
        ...story,
        composition: {
          ...journey,
          roleBindings: [
            ...(journey.roleBindings ?? []),
            {
              slotStepRef,
              providerStoryId: provider.id,
              returnStepId: through,
              inputBindings: Object.fromEntries(bound),
              ...(alias !== undefined && { alias }),
            },
          ],
        },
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
        journey.prerequisiteBindings?.some(
          (item) =>
            canonicalStepRef(root.id, item.targetRef) ===
            canonicalStepRef(root.id, targetRef),
        )
      )
        reject(at, 'story.binding', `前置槽 ${targetRef} 已有绑定。`);
      const expected =
        edge.stepId === undefined
          ? undefined
          : this.operation(at, {
              tag: 'step',
              story: edge.storyId,
              id: edge.stepId,
            });
      const actual = operations.find(
        ({ id }) => id === (through ?? expected?.id),
      );
      if (expected && actual?.objectRef !== expected.objectRef)
        reject(
          at,
          'story.prerequisite',
          `此槽需要「${this.plan.resolve(origin(at), expected.objectRef).label}」的真实步骤。`,
          operations
            .filter((step) => step.objectRef === expected.objectRef)
            .map(({ id }) => id),
        );
      const raw = options.get('overrides');
      this.flows.saveSource(origin(at), {
        ...story,
        composition: {
          ...journey,
          prerequisiteBindings: [
            ...(journey.prerequisiteBindings ?? []),
            {
              targetRef,
              providerStoryId: provider.id,
              ...(through !== undefined && { stepId: through }),
              ...(raw !== undefined && {
                instanceOverrides: this.overrides(at, provider, raw),
              }),
            },
          ],
        },
      });
    }
    return { tag: 'effect' };
  }
  private overrides(at: Position, provider: Story, raw: Value) {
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
            const step =
              operationByName(this.flows, at, provider, id) ??
              reject(at, 'story.stepNotFound', `找不到原步骤 ${id}。`);
            const edits = record(at, patch, ['asOf', 'values']);
            if (
              edits.has('values') &&
              step.operation.action !== 'create' &&
              step.operation.action !== 'update'
            )
              reject(at, 'story.overrides', '只能修改创建或更新操作的字段值。');
            return [
              id,
              {
                ...(edits.has('asOf') && {
                  asOf: clock(at, edits.get('asOf')),
                }),
                ...(edits.has('values') && {
                  values: values(
                    at,
                    edits.get('values'),
                    this.plan.resolve(origin(at), step.objectRef),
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
    return parsed.data;
  }
}
