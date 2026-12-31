import {
  applyStoryCatalog,
  storyExecutionPlan,
  storyExecutionRef,
  storyExecutionIndex,
  storyTarget,
  strictValidateDomainModel,
  type StoryExecutionRow,
} from '@evidence/model-core';
import {
  decisionRequestRef,
  expectedStoryRejectionStatus,
  isContractContext,
  isFulfillmentRequest,
  ruleRejectionContract,
  TimestampSchema,
  type RuleAST,
  type RuleCounterexample,
  type RuleRejectionContract,
  type Story,
  type StoryContent,
} from '@evidence/schema';
import type { AlternativeState } from './storyAlternativeModel';
import type { SourceLine } from './useSourceStories';
import {
  availableOutputs,
  bindOperation,
  branchPrefix,
} from './storyBranchPrefix';

type Model = Pick<AlternativeState, 'document' | 'graph'>;

interface Rejection {
  key: string;
  title: string;
  status: number;
  counterexample?: {
    rule: RuleAST;
    contract: RuleRejectionContract;
    example: RuleCounterexample;
  };
}

export interface BranchPreview {
  upsert: Story[];
  negative: { sequence: number; status: number }[];
  count: number;
}

interface BranchContext {
  base: Story;
  line: SourceLine;
  others: Story[];
  rows: StoryExecutionRow[];
  outputs: StoryExecutionRow[];
  rules: RuleAST[];
  fork?: { storyId: string; stepId: string; contextRef: string; start: number };
  continuations: Story[];
  remedies: Set<string>;
  rejections: Rejection[];
  anchor?: StoryExecutionRow;
}
export interface BranchFields {
  condition: string;
  disposition: string;
  continuation: string;
  bindings: Record<string, string>;
  trigger: string;
  asOf: string;
}

export function branchContext(
  { document, graph }: Model,
  base: Story,
  others: Story[],
  line: SourceLine,
): BranchContext {
  const { sources: set, generated } = storyExecutionIndex(document);
  const plan = storyExecutionPlan(document, base.id, set);
  const op = line.operation;
  let rows: StoryExecutionRow[] = [];
  if (plan && op) {
    const ref = storyExecutionRef(plan, op.ref);
    const at = plan.rows.findIndex((row) => row.ref === ref);
    if (at !== -1) rows = plan.rows.slice(0, at + 1);
  } else if (plan?.source.type === 'business_story') {
    const before = new Set<string>();
    for (const scene of plan.source.scenes) {
      if (scene.id === line.key) break;
      before.add(scene.id);
    }
    for (const row of plan.rows) {
      if (!before.has(row.sceneId)) break;
      rows.push(row);
    }
  }
  const anchor = op && rows.at(-1);
  const parent = op?.story;
  const canFork =
    anchor &&
    op.canOmit &&
    parent?.type === 'fulfillment_story' &&
    (base.id === parent.id || plan?.source.type === 'business_story') &&
    !Object.keys(parent.inputs).length &&
    !base.composition &&
    !generated.includes(parent.id) &&
    isContractContext(graph.getEntity(parent.contextRef)) &&
    (isFulfillmentRequest(graph.getEntity(op.entityId)) ||
      document.relationships.some(
        (edge) =>
          edge.sourceRef === op.entityId &&
          (edge.flowKind === 'breach_compensation' ||
            edge.flowKind === 'automatic_expiry' ||
            edge.flowKind === 'escalation'),
      ));
  const fork = canFork
    ? {
        storyId: parent.id,
        stepId: op.step.id,
        contextRef: parent.contextRef,
        start:
          base.id === parent.id
            ? 0
            : rows.findIndex((row) => row.sceneId === op.sceneId),
      }
    : undefined;
  const rules = fork
    ? document.rules.filter(
        (rule) =>
          !graph.hasDuplicateRule(rule.id) &&
          rule.contextRef === fork.contextRef &&
          decisionRequestRef(rule) === op?.entityId,
      )
    : [];
  const rejections: Rejection[] = anchor
    ? document.rules.flatMap((rule) => {
        const contract = ruleRejectionContract(rule.kind);
        if (!contract || graph.hasDuplicateRule(rule.id)) return [];
        return (rule.counterexamples ?? []).flatMap((example) => {
          const target = storyTarget(
            document,
            example.storyId,
            example.atStepId,
            set,
          );
          if (
            !target ||
            (example.storyId === base.id
              ? target.ref !== anchor.ref
              : target.storyId !== anchor.storyId ||
                target.stepId !== anchor.stepId ||
                example.storyId !== anchor.storyId ||
                !Object.keys(op.story.inputs).length)
          )
            return [];
          return [
            {
              key: `${rule.id}/${example.id}`,
              title: `${rule.label} · ${example.title}`,
              status: contract.status,
              counterexample: { rule, contract, example },
            },
          ];
        });
      })
    : [];
  const expected = anchor && expectedStoryRejectionStatus(anchor.step);
  if (expected)
    rejections.unshift({
      key: '@expected',
      title: '沿用本步的预期拒绝',
      status: expected,
    });
  const outputs = availableOutputs(rows);
  const continuations = others.filter(
    (item) =>
      !item.composition &&
      (!item.forkedFrom ||
        (item.forkedFrom.storyId === fork?.storyId &&
          item.forkedFrom.stepId === fork.stepId)),
  );
  const remedies = new Set(
    set.fulfillmentStories
      .filter(
        (story) =>
          story.contextRef === fork?.contextRef &&
          story.steps.some((step) => step.operation === 'issue'),
      )
      .map(({ id }) => id),
  );
  return {
    base,
    line,
    others,
    rows,
    outputs,
    rules,
    fork,
    continuations,
    remedies,
    rejections,
    anchor,
  };
}

export function branchSelection(context: BranchContext, fields: BranchFields) {
  const { fork, continuations, outputs } = context;
  const next = continuations.find(({ id }) => id === fields.continuation);
  const rejection = context.rejections.find(
    ({ key }) => key === fields.trigger,
  );
  const rule = context.rules.find(({ id }) => id === fields.trigger);
  const modeled = !!next?.forkedFrom || !!rule;
  const inputs = Object.entries(next?.inputs ?? {}).map(([name, type]) => ({
    name,
    type,
    choices: outputs.filter(
      (row) =>
        row.entityRef === type &&
        (!modeled ||
          (row.storyId === fork?.storyId &&
            row.sceneId === context.anchor?.sceneId)),
    ),
  }));
  const missing = inputs.find(
    ({ name, choices }) =>
      !choices.some(({ ref }) => ref === fields.bindings[name]),
  );
  const compatible =
    !modeled || !!(next && fork && context.remedies.has(next.id));
  return { next, rejection, rule, modeled, inputs, missing, compatible };
}

function rejectedPrefix(context: BranchContext, rejection: Rejection) {
  const { anchor, rows } = context;
  if (!rejection.counterexample) return branchPrefix(rows).steps;
  const { rule, contract, example } = rejection.counterexample;
  if (!anchor) throw Error('请重新选择负向验收的步骤。');
  let end = rows.length - 1;
  let basedOn: string[] | undefined;
  if (example.basedOn) {
    end = 0;
    basedOn = example.basedOn.map((key) => {
      if (key.startsWith(`${anchor.storyId}#`))
        key = key.slice(anchor.storyId.length + 1);
      const ref = key.includes('#')
        ? key
        : key.startsWith('input.')
          ? anchor.bindings[key.slice(6)]
          : `${anchor.sceneId}#${key}`;
      const at = rows.findIndex((row) => row.ref === ref);
      if (at < 0 || at === rows.length - 1)
        throw Error(`找不到反例的前序依据「${key}」。`);
      end = Math.max(end, at + 1);
      return rows[at]!.ref;
    });
  }
  const { steps } = branchPrefix([...rows.slice(0, end), anchor], basedOn);
  const step = steps.at(-1)!;
  if (step.kind !== 'operation') throw Error('负向验收需要操作步骤。');
  if (example.inputs)
    Object.assign(step, {
      values: { ...('values' in step && step.values), ...example.inputs },
    });
  step.expect = {
    ...example.expect,
    '$.status': contract.status,
    '$.code': contract.code,
    '$.failedRuleRef': rule.id,
  };
  return steps;
}

function forkStory(
  context: BranchContext,
  fields: BranchFields,
  next: Story,
  id: string,
): Story {
  const { rows, fork, anchor } = context;
  if (!fork || !anchor) throw Error('当前步骤不是可用的违约分叉位置。');
  const { storyId, stepId } = fork;
  const asOf = fields.asOf.trim();
  const first = next.scenes[0]!.steps[0]!;
  if (
    first.kind === 'operation' &&
    first.asOf &&
    anchor.step.asOf &&
    Date.parse(first.asOf) < Date.parse(anchor.step.asOf)
  )
    throw Error('接续故事的第一步早于分叉位置，请选择其他故事。');
  if (asOf) {
    if (!TimestampSchema.safeParse(asOf).success)
      throw Error('请填写带时区的分叉时间。');
    if (
      (anchor.step.asOf && Date.parse(asOf) < Date.parse(anchor.step.asOf)) ||
      (first.kind === 'operation' &&
        first.asOf &&
        Date.parse(asOf) > Date.parse(first.asOf))
    )
      throw Error('分叉时间不能早于所选步骤，也不能晚于接续故事的第一步。');
  }
  const resolve = (ref: string) => {
    if (ref.startsWith('input.')) {
      const bound = rows.find(
        (row) => row.ref === fields.bindings[ref.slice(6)],
      );
      if (!bound) throw Error(`请绑定输入「${ref.slice(6)}」。`);
      return `${storyId}#${bound.stepId}`;
    }
    return ref.startsWith(`${next.id}#`) ? ref.slice(next.id.length + 1) : ref;
  };
  return {
    ...next,
    id,
    inputs: {},
    title: fields.condition.trim(),
    kind: 'breach_branch',
    provenance: 'simulation',
    tags: [`variation:${context.base.id}`],
    notes: fields.disposition.trim(),
    description: `「${context.base.title}」${context.line.key} · 接续「${next.title}」`,
    forkedFrom: {
      storyId,
      stepId,
      reason: fields.condition.trim(),
      ...(fields.trigger && { triggerRuleRef: fields.trigger }),
      ...(asOf && { asOf }),
    },
    scenes: next.scenes.map((scene) => ({
      ...scene,
      steps: scene.steps.map((step) =>
        step.kind === 'operation' ? bindOperation(step, resolve) : step,
      ),
    })),
  };
}

/** The preview is the exact catalog edit. A nested fork substitutes the selected
 * call, since a breach story already inherits its own parent through the anchor. */
export function branchStory(
  { document }: Model,
  context: BranchContext,
  fields: BranchFields,
): BranchPreview {
  const { base, others, line, rows, fork } = context;
  const { next, modeled, rule, rejection, compatible, missing } =
    branchSelection(context, fields);
  if (!compatible) throw Error('请为触发规则选择同一业务边界内的履约故事。');
  if (missing) throw Error(`请先绑定输入「${missing.name}」。`);
  if (fields.continuation && !next) throw Error('接续故事已变化，请重新选择。');
  if (next && rejection) throw Error('负向验收不接续其他故事。');
  if ((next || rejection) && line.operation && !context.anchor)
    throw Error('找不到分叉位置，请重新选择步骤。');
  if (fields.trigger && !rule && !rejection)
    throw Error('触发规则已变化，请重新选择。');
  const title = fields.condition.trim();
  const id = `variant-${crypto.randomUUID()}`;
  const upsert: Story[] = [];
  const direct = modeled && fork?.storyId === base.id;
  if (modeled && next)
    upsert.push(forkStory(context, fields, next, direct ? id : `${id}.remedy`));
  if (!direct) {
    const prefix = next
      ? branchPrefix(modeled ? rows.slice(0, fork!.start) : rows)
      : undefined;
    const steps: StoryContent[] = [
      ...(prefix?.steps ?? []),
      {
        kind: 'narrative',
        id: 'condition',
        text: `在「${line.text}」这一步，如果${title}`,
      },
      ...(rejection ? rejectedPrefix(context, rejection) : []),
      { kind: 'narrative', id: 'disposition', text: fields.disposition.trim() },
    ];
    if (next && prefix)
      steps.push({
        kind: 'reference',
        id: 'continuation',
        storyRef: modeled ? upsert[0]!.id : next.id,
        bindings: modeled
          ? {}
          : Object.fromEntries(
              Object.keys(next.inputs).map((name) => [
                name,
                prefix.refs.get(fields.bindings[name]!)!,
              ]),
            ),
      });
    upsert.unshift({
      type: 'story',
      id,
      title,
      inputs: {},
      provenance: 'simulation',
      tags: [`variation:${base.id}`],
      description: `「${base.title}」${line.group} · ${line.key}`,
      scenes: [{ id: 'alternative', title, steps }],
    });
  }
  const preview = { ...document };
  applyStoryCatalog(preview, [base, ...others, ...upsert]);
  const plan = storyExecutionPlan(preview, id)!;
  if (plan.diagnostics.length) throw Error(plan.diagnostics[0]!.message);
  if (modeled) {
    const issue = strictValidateDomainModel(preview).issues.find(
      ({ objectId }) => upsert.some((story) => story.id === objectId),
    );
    if (issue) throw Error(`接续故事与分叉条件不符。${issue.message}`);
  }
  const negative = plan.rows.flatMap(({ step }, i) => {
    const status = expectedStoryRejectionStatus(step);
    return status ? [{ sequence: i + 1, status }] : [];
  });
  return { upsert, negative, count: plan.rows.length };
}
