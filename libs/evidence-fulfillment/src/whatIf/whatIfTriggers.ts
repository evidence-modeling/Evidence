import {
  type ASTNode,
  resolveCelReference,
  walkCelAst,
  type CelScope,
} from '@evidence/cel/ast';
import type { AttributeAST, RuleAST } from '@evidence/schema';
import {
  celValueToJson,
  compileCelExpression,
  validateTypedValue,
} from '@evidence/cel';
import {
  type DomainGraph,
  formatBusinessQuantity,
  type FlowStepTrace,
  whatIfRulesForStep,
} from '@evidence/model-core';

import {
  createWhatIfScenario,
  graphWhatIfPlan,
  whatIfAttempt,
  type WhatIfAttempt,
  type WhatIfCompletionGap,
  type WhatIfExpectedItem,
  type WhatIfHypothesis,
  type WhatIfTraceInput,
} from './whatIfScenario.js';

import {
  evaluateStructuralWhatIf,
  structuralWhatIfTrigger,
} from './structuralWhatIf.js';

type TimeTriggerKind = 'missing_confirmation' | 'late_confirmation';
export type WhatIfTriggerCategory =
  | TimeTriggerKind
  | 'deficit'
  | 'quality_failed'
  | 'missing_proof';

export interface WhatIfTrigger {
  readonly id: string;
  readonly category: WhatIfTriggerCategory;
  readonly mode?: 'structural';
  readonly label: string;
  readonly triggerSummary: string;
  readonly targetedRuleId?: string;
  readonly deadlineDisplay?: string;
  readonly obligorLabel?: string;
  readonly fulfillmentAction?: string;
  readonly expectedItems: readonly WhatIfExpectedItem[];
  readonly hypothesis: WhatIfHypothesis;
}

export interface WhatIfTriggerEvaluation {
  readonly trigger: WhatIfTrigger;
  readonly ruleOutcomes: readonly {
    readonly ruleId: string;
    readonly label: string;
    readonly kind: 'completion' | 'breach';
    readonly result: boolean;
    readonly description?: string;
  }[];
  readonly unevaluatedRules?: readonly {
    readonly ruleId: string;
    readonly label: string;
    readonly reason: string;
  }[];
  readonly attempts?: readonly WhatIfAttempt[];
  readonly completionGap?: WhatIfCompletionGap;
  readonly adjudication?: {
    readonly stepRef: string;
    readonly acceptedStepRefs: readonly string[];
  };
  readonly structuralBreach?: {
    readonly kind: TimeTriggerKind;
    readonly deadline: string;
    readonly expectedItems: readonly WhatIfExpectedItem[];
  };
  readonly breached: boolean;
  readonly blockedEntityIds?: readonly string[];
  readonly missingRemedy?: string;
}

type BoundField = {
  entityId: string;
  field: AttributeAST;
  value: unknown;
  money?: Record<string, unknown>;
};

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function whenEvaluable<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

function boundField(
  graph: DomainGraph,
  rule: RuleAST,
  bindings: Record<string, unknown>,
  node: ASTNode,
  scope: CelScope,
): BoundField | undefined {
  const ref = resolveCelReference(node, scope);
  if (!ref?.members.length) return;
  const binding = rule.bindings[ref.root];
  if (!binding || !('ref' in binding)) return;
  const field = graph.attribute(binding.ref, ref.members[0]!.name);
  if (!field) return;
  const candidate = bindings[ref.root];
  const values =
    ref.iterated && Array.isArray(candidate) && candidate.length === 1
      ? candidate[0]
      : candidate;
  const value = record(values) ? values[field.name] : undefined;
  if (ref.members.length === 1) return { entityId: binding.ref, field, value };
  if (
    ref.members.length === 2 &&
    field.valueType === 'money' &&
    ref.members[1]!.name === 'minorUnits' &&
    (value === undefined || record(value))
  )
    return {
      entityId: binding.ref,
      field,
      value: value?.minorUnits,
      money: value,
    };
  return undefined;
}

function boundFields(
  graph: DomainGraph,
  rule: RuleAST,
  bindings: Record<string, unknown>,
  node: ASTNode,
  scope: CelScope,
): BoundField[] {
  const fields = new Map<string, BoundField>();
  walkCelAst(node, (child, childScope) => {
    const field = boundField(graph, rule, bindings, child, childScope);
    if (field) {
      const key = `${field.entityId}:${field.field.name}`;
      const previous = fields.get(key);
      if (!previous || (!previous.money && field.money)) fields.set(key, field);
    }
  });
  return [...fields.values()];
}

function belowTarget(target: unknown, actual: BoundField): number | undefined {
  const type = actual.field.valueType;
  if (typeof target !== 'number' && typeof target !== 'string') return;
  if (type === 'int' || type === 'uint' || type === 'money') {
    if (typeof target !== 'number' || !Number.isSafeInteger(target)) return;
    const below = target - 1;
    if (!Number.isSafeInteger(below) || (type === 'uint' && below < 0)) return;
    if (
      actual.value !== undefined &&
      (typeof actual.value !== 'number' ||
        !Number.isSafeInteger(actual.value) ||
        below >= actual.value)
    )
      return;
    return below;
  }
  if (
    type !== 'double' &&
    type !== 'decimal' &&
    typeof actual.value !== 'number'
  )
    return;
  const n = Number(target);
  if (!Number.isFinite(n)) return;
  const [mantissa, exponent = '0'] = String(n).split('e');
  const precision = Math.max(
    0,
    (mantissa!.split('.')[1]?.length ?? 0) - Number(exponent),
  );
  const below = Number(
    (n - 10 ** -precision).toFixed(Math.min(precision, 100)),
  );
  return below < n &&
    (actual.value === undefined || below < Number(actual.value))
    ? below
    : undefined;
}

type Scenario = ReturnType<typeof createWhatIfScenario>;
type Trial = ReturnType<Scenario['apply']>;

const names = (items: readonly { label: string }[]) =>
  items.map(({ label }) => `《${label}》`).join('、');

function timeTriggers(
  step: FlowStepTrace,
  scenario: Scenario,
  baseline: Trial,
  rules: readonly RuleAST[],
  obligorLabel: string | undefined,
): WhatIfTrigger[] {
  const { definition, expectedItems } = scenario;
  if (!definition || !expectedItems.length) return [];
  const due = whenEvaluable(baseline.requestDeadline);
  if (!due) return [];
  const day = 86_400_000;
  if (!step.asOf) return [];
  const latest = Date.parse(step.asOf);
  const nextDay = Date.parse(due.value) + day;
  const alreadyLate = latest >= nextDay;
  const instant = new Date(alreadyLate ? latest + day : nextDay);
  const late = instant.toISOString();
  if (validateTypedValue(late, 'timestamp')) return [];
  const lateTrial = scenario.apply({ asOf: late });
  const deadline = whenEvaluable(lateTrial.requestDeadline);
  if (!deadline?.overdue) return [];
  const format = new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'long',
    timeStyle: 'short',
    hourCycle: 'h23',
    timeZone: deadline.value.match(/[+-]\d{2}:\d{2}$/u)?.[0] ?? 'UTC',
  });
  const deadlineDisplay = format.format(Date.parse(deadline.value));
  const obligor = obligorLabel ?? '义务方';
  const action = definition.request.fulfillmentAction;
  const card = (
    category: TimeTriggerKind,
    label: string,
    triggerSummary: string,
    hypothesis: WhatIfHypothesis,
    trial: Trial,
  ): WhatIfTrigger => {
    const target = rules.find(
      (rule) =>
        whenEvaluable(() => trial.decide(rule).result) ===
        (rule.kind === 'breach'),
    );
    return {
      id: `${step.objectRef}:${category}`,
      category,
      label,
      triggerSummary,
      hypothesis,
      targetedRuleId: target?.id,
      deadlineDisplay,
      obligorLabel,
      fulfillmentAction: definition.request.fulfillmentAction,
      expectedItems,
    };
  };
  const missing = card(
    'missing_confirmation',
    `到期仍未${action ?? '履约'}`,
    `过了 ${deadlineDisplay}，${obligor}仍未完成约定（未收到${names(expectedItems)}）`,
    { asOf: late },
    lateTrial,
  );
  const confirmations = expectedItems.filter(
    ({ kind }) => kind === 'confirmation',
  );
  if (!confirmations.length) return [missing];
  const hypothesis = { asOf: late, confirmedAt: late };
  return [
    missing,
    card(
      'late_confirmation',
      `超时后才${action ?? '确认'}`,
      `${obligor}在 ${deadlineDisplay} 之后才提交${names(confirmations)}`,
      hypothesis,
      scenario.apply(hypothesis),
    ),
  ];
}

type FieldTrial = Pick<WhatIfTrigger, 'label' | 'triggerSummary'> & {
  category: 'deficit' | 'quality_failed';
  normal: unknown;
  abnormal: unknown;
};

function qualityTrial(
  source: BoundField,
  target: unknown,
  matchesOnFailure: boolean,
  documentLabel: string,
  obligor: string,
): FieldTrial | undefined {
  const type = source.field.valueType;
  let different: string | boolean;
  if (type === 'bool' && typeof target === 'boolean') different = !target;
  else if ((type === 'enum' || type === 'string') && typeof target === 'string')
    different = target === 'failed' ? 'passed' : 'failed';
  else return;
  const label = source.field.label;
  return {
    category: 'quality_failed',
    label: `「${label}」未达标`,
    triggerSummary: `${obligor}提交的《${documentLabel}》中「${label}」未达约定`,
    normal: matchesOnFailure ? different : target,
    abnormal: matchesOnFailure ? target : different,
  };
}

function deficitTrial(
  source: BoundField,
  limit: BoundField | undefined,
  target: unknown,
  strictMinimum: boolean,
  obligor: string,
): FieldTrial | undefined {
  if (
    source.money &&
    limit?.money &&
    source.money.currency !== limit.money.currency
  )
    return;
  const money = source.money ?? limit?.money;
  if (source.field.valueType === 'money' && !money) return;
  const below = belowTarget(target, source);
  if (below === undefined) return;
  const quantity = (amount: unknown) =>
    source.field.valueType === 'money'
      ? { ...money, minorUnits: amount }
      : amount;
  const abnormal = quantity(below);
  const actual = formatBusinessQuantity(source.field, abnormal);
  const agreed = formatBusinessQuantity(source.field, quantity(target));
  const shortfall =
    actual && agreed
      ? `只有 ${actual}，少于约定的 ${agreed}`
      : '略低于约定金额';
  const label = source.field.label.replace(/最小(?:货币)?单位/gu, '');
  let normal = source.value ?? target;
  if (source.value === undefined && strictMinimum) {
    normal = Number(target) + 1;
    const type = source.field.valueType;
    if (
      (type === 'int' || type === 'uint' || type === 'money') &&
      !Number.isSafeInteger(normal)
    )
      return;
  }
  return {
    category: 'deficit',
    label: `「${label}」不足`,
    triggerSummary: `${obligor}的${label}${shortfall}`,
    normal: quantity(normal),
    abnormal,
  };
}

function* derivationInputs(
  graph: DomainGraph,
  root: BoundField,
  visited = new Set<AttributeAST>(),
): Generator<BoundField> {
  if (visited.has(root.field)) return;
  visited.add(root.field);
  const rule =
    graph.derivationRule(root.entityId, root.field.name) ??
    graph
      .rulesAffecting(root.entityId)
      .find(
        (rule) =>
          rule.kind === 'derivation' &&
          rule.target?.entityRef === root.entityId &&
          rule.target.attribute === root.field.name,
      );
  if (rule?.kind === 'derivation') {
    const ast = whenEvaluable(
      () => compileCelExpression(rule.expression).expr.ast,
    );
    if (ast)
      for (const field of boundFields(graph, rule, {}, ast, new Map()))
        yield* derivationInputs(graph, field, visited);
  } else if (root.field.source?.kind === 'reference') {
    const { entityRef, attribute } = root.field.source;
    const field = graph.attribute(entityRef, attribute);
    if (field)
      yield* derivationInputs(
        graph,
        { entityId: entityRef, field, value: undefined },
        visited,
      );
  } else yield root;
}

type QuantityProbe = 'rejected' | 'unchanged' | 'shortfall';

function lowerQuantity(
  amount: number | string,
  nearest: number,
  integer: boolean,
  probe: (candidate: number) => QuantityProbe,
): number | undefined {
  if (probe(nearest) === 'shortfall') return nearest;
  if (integer) {
    let low = 0;
    let high = nearest - 1;
    while (low <= high) {
      const middle = low + Math.floor((high - low) / 2);
      const outcome = probe(middle);
      if (outcome === 'shortfall') return middle;
      if (outcome === 'unchanged') high = middle - 1;
      else low = middle + 1;
    }
  } else if (Number(amount) > 0) {
    const half = Number(amount) / 2;
    if (half !== nearest && probe(half) === 'shortfall') return half;
    if (nearest !== 0 && probe(0) === 'shortfall') return 0;
  }
  return undefined;
}

function derivedDeficit(
  graph: DomainGraph,
  scenario: Scenario,
  rule: RuleAST,
  ast: ASTNode,
  obligor: string,
): WhatIfTrigger | undefined {
  const fails = rule.kind === 'breach';
  for (const derived of boundFields(graph, rule, {}, ast, new Map())) {
    if (!scenario.downstreamInputs.has(derived.entityId)) continue;
    const adjudicator =
      rule.trigger?.event === 'on_write' &&
      graph.getEntity(rule.trigger.subjectRef)?.category === 'evidence'
        ? rule.trigger.subjectRef
        : derived.entityId;
    for (const { entityId, field } of derivationInputs(graph, derived)) {
      if (
        field === derived.field ||
        !scenario.downstreamInputs.get(entityId)?.includes(field)
      )
        continue;
      const type = field.valueType;
      const integer = type === 'int' || type === 'uint' || type === 'money';
      if (!integer && type !== 'double' && type !== 'decimal') continue;
      for (const { through, source } of scenario.recordedTrials(
        adjudicator,
        entityId,
      )) {
        const value = source.values[field.name];
        if (validateTypedValue(value, type)) continue;
        const money = type === 'money' && record(value) ? value : undefined;
        const amount = money ? money.minorUnits : value;
        if (typeof amount !== 'number' && typeof amount !== 'string') continue;
        const nearest = belowTarget(amount, {
          entityId,
          field,
          value: amount,
          money,
        });
        if (nearest === undefined) continue;
        const replay = { through: through.ref, stepRef: source.ref };
        const normal = whenEvaluable(() =>
          scenario.apply({ replay: { ...replay, values: {} } }),
        );
        if (
          !normal ||
          normal.attempts.some(({ ok }) => !ok) ||
          whenEvaluable(() => normal.decide(rule).result) !== !fails
        )
          continue;
        const deadline = normal.requestDeadline();
        if (deadline && Date.parse(normal.asOf) < Date.parse(deadline.value))
          continue;

        const hypothesisFor = (candidate: number) => ({
          replay: {
            ...replay,
            values: {
              [field.name]: money
                ? { ...money, minorUnits: candidate }
                : candidate,
            },
          },
        });
        const lower = lowerQuantity(amount, nearest, integer, (candidate) => {
          const trial = whenEvaluable(() =>
            scenario.apply(hypothesisFor(candidate)),
          );
          if (!trial || trial.attempts.some(({ ok }) => !ok)) return 'rejected';
          return whenEvaluable(() => trial.decide(rule).result) === fails
            ? 'shortfall'
            : 'unchanged';
        });
        if (lower === undefined) continue;
        const hypothesis = hypothesisFor(lower);
        const display =
          formatBusinessQuantity(field, hypothesis.replay.values[field.name]) ??
          String(lower);
        const label = field.label.replace(/最小(?:货币)?单位/gu, '');
        return {
          id: `${rule.id}:deficit`,
          category: 'deficit',
          label: `「${label}」不足`,
          triggerSummary: `试算${obligor}的《${source.entityLabel}》中「${label}」降至 ${display}，重算后未达约定`,
          targetedRuleId: rule.id,
          expectedItems: scenario.expectedItems,
          hypothesis,
        };
      }
    }
  }
  return undefined;
}

function fieldTriggers(
  graph: DomainGraph,
  step: FlowStepTrace,
  scenario: Scenario,
  baseline: Trial,
  rules: readonly RuleAST[],
  obligor: string,
) {
  const found = new Map<FieldTrial['category'], WhatIfTrigger>();
  for (const rule of rules) {
    const breach = rule.kind === 'breach';
    const bindings = whenEvaluable(() => baseline.bindingsOf(rule));
    const ast = whenEvaluable(
      () => compileCelExpression(rule.expression).expr.ast,
    );
    if (!bindings || !ast) continue;
    walkCelAst(ast, (node, scope) => {
      if (
        node.op !== '==' &&
        node.op !== '!=' &&
        node.op !== '<' &&
        node.op !== '<=' &&
        node.op !== '>' &&
        node.op !== '>='
      )
        return;
      const equality = node.op === '==' || node.op === '!=';
      const matchesOnFailure = breach === (node.op === '==');
      const tryField = (operand: ASTNode, threshold: ASTNode) => {
        const sources = new Map<string, BoundField>();
        const direct = boundField(graph, rule, bindings, operand, scope);
        if (direct)
          sources.set(`${direct.entityId}:${direct.field.name}`, direct);
        for (const field of boundFields(graph, rule, bindings, operand, scope))
          sources.set(`${field.entityId}:${field.field.name}`, field);
        const limit =
          boundField(graph, rule, bindings, threshold, scope) ??
          boundFields(graph, rule, bindings, threshold, scope)[0];
        const target =
          threshold.op === 'value'
            ? whenEvaluable(() => celValueToJson(threshold.args))
            : (limit?.value ??
              (limit?.entityId === step.objectRef
                ? step.values[limit.field.name]
                : undefined));
        for (const source of sources.values()) {
          const downstream = scenario.downstreamInputs.has(source.entityId);
          const inputs = downstream
            ? scenario.downstreamInputs.get(source.entityId)
            : source.entityId === step.objectRef && source.value !== undefined
              ? scenario.inputAttributes
              : undefined;
          if (!inputs?.includes(source.field)) continue;
          let trial: FieldTrial | undefined;
          if (equality && downstream && threshold.op === 'value')
            trial = qualityTrial(
              source,
              target,
              matchesOnFailure,
              graph.getEntity(source.entityId)!.label,
              obligor,
            );
          if (!trial && (!equality || !matchesOnFailure)) {
            const strictMinimum =
              !equality && breach === (node.op === '<=' || node.op === '>=');
            trial = deficitTrial(source, limit, target, strictMinimum, obligor);
          }
          if (!trial || found.has(trial.category)) continue;
          const hypothesis = scenario.fieldTrial(
            source.entityId,
            source.field.name,
            trial.abnormal,
          );
          const decide = (h: WhatIfHypothesis) =>
            whenEvaluable(() => scenario.apply(h).decide(rule).result);
          if (
            decide(hypothesis) !== breach ||
            decide(
              scenario.fieldTrial(
                source.entityId,
                source.field.name,
                trial.normal,
              ),
            ) !== !breach
          )
            continue;
          const { category, label, triggerSummary } = trial;
          found.set(category, {
            id: `${rule.id}:${category}`,
            category,
            label,
            triggerSummary,
            targetedRuleId: rule.id,
            expectedItems: scenario.expectedItems,
            hypothesis,
          });
        }
      };
      const [left, right] = node.args;
      if (equality) {
        tryField(left, right);
        tryField(right, left);
      } else if (breach === (node.op === '<' || node.op === '<='))
        tryField(left, right);
      else tryField(right, left);
    });
    if (!found.has('deficit')) {
      const counterexample = whenEvaluable(() =>
        derivedDeficit(graph, scenario, rule, ast, obligor),
      );
      if (counterexample) found.set('deficit', counterexample);
    }
    if (found.size === 2) break;
  }
  return [...found.values()];
}

export function buildDeterministicWhatIfTriggers(
  graph: DomainGraph,
  trace: WhatIfTraceInput,
  step: FlowStepTrace,
  rules?: readonly RuleAST[],
): readonly WhatIfTrigger[] {
  if (step.entityKind !== 'fulfillment_request') return [];
  const structural = () =>
    whenEvaluable(() => {
      graphWhatIfPlan(graph, trace);
      return [
        structuralWhatIfTrigger(graph, step.objectRef, 'missing_confirmation'),
      ];
    }) ?? [];
  if (!step.asOf || (!trace.scene && !Object.keys(step.values).length))
    return structural();
  const decisions = [...whatIfRulesForStep(graph, step.objectRef, rules)].sort(
    (a, b) => Number(b.kind === 'breach') - Number(a.kind === 'breach'),
  );
  const scenario = whenEvaluable(() =>
    createWhatIfScenario(graph, trace, step, decisions),
  );
  const baseline = whenEvaluable(() => scenario?.apply());
  if (!scenario || !baseline)
    return step.acceptanceStatus === 'frontier' ||
      step.acceptanceStatus === 'waiting_upstream'
      ? structural()
      : [];
  const { definition, expectedItems } = scenario;
  if (!definition) return [];
  const obligorLabel =
    definition.obligorRoleRef &&
    graph.getEntity(definition.obligorRoleRef)?.label;
  const obligor = obligorLabel ?? '义务方';
  const found = [
    ...timeTriggers(step, scenario, baseline, decisions, obligorLabel),
    ...fieldTriggers(graph, step, scenario, baseline, decisions, obligor),
  ];
  const proofs = expectedItems.filter(({ kind }) => kind === 'proof');
  if (definition.confirmations.length && proofs.length)
    found.push({
      id: `${step.objectRef}:missing_proof`,
      category: 'missing_proof',
      label: '缺少佐证单据',
      triggerSummary: `${obligor}虽已提交${names(definition.confirmations)}，但缺少${names(proofs)}`,
      expectedItems,
      hypothesis: { confirmedAt: step.asOf, omitProofs: true },
    });
  return found;
}

function timeBreach(
  { category, hypothesis }: WhatIfTrigger,
  expectedItems: readonly WhatIfExpectedItem[],
  trial: Trial,
): WhatIfTriggerEvaluation['structuralBreach'] {
  if (
    (category !== 'missing_confirmation' && category !== 'late_confirmation') ||
    !expectedItems.length
  )
    return;
  const deadline = trial.requestDeadline();
  if (!deadline?.overdue) return;
  const { confirmedAt } = hypothesis;
  if (category === 'late_confirmation') {
    if (
      !confirmedAt ||
      Date.parse(confirmedAt) <= Date.parse(deadline.value) ||
      !expectedItems.some(({ kind }) => kind === 'confirmation')
    )
      return;
  } else if (confirmedAt !== undefined) return;
  return { kind: category, deadline: deadline.value, expectedItems };
}

export function evaluateWhatIfTrigger(
  graph: DomainGraph,
  trace: WhatIfTraceInput,
  step: FlowStepTrace,
  trigger: WhatIfTrigger,
  { collectRuleErrors = false } = {},
): WhatIfTriggerEvaluation {
  if (
    trigger.mode === 'structural' &&
    (trigger.category === 'missing_confirmation' ||
      trigger.category === 'late_confirmation' ||
      trigger.category === 'missing_proof')
  ) {
    graphWhatIfPlan(graph, trace);
    return evaluateStructuralWhatIf(graph, step.objectRef, trigger.category);
  }
  const rules = whatIfRulesForStep(graph, step.objectRef);
  if (
    !collectRuleErrors &&
    trigger.targetedRuleId !== undefined &&
    !rules.some(({ id }) => id === trigger.targetedRuleId)
  )
    throw new Error(
      'The trigger must target a decision on the current fulfillment request.',
    );
  const scenario = createWhatIfScenario(graph, trace, step, rules);
  const trial = scenario.apply(trigger.hypothesis);
  const structuralBreach = timeBreach(trigger, scenario.expectedItems, trial);
  const missingProof =
    trigger.category === 'missing_proof' &&
    trigger.hypothesis.omitProofs === true &&
    !!scenario.definition?.confirmations.length &&
    scenario.expectedItems.some(({ kind }) => kind === 'proof');
  const fieldTrial =
    trigger.category === 'deficit' || trigger.category === 'quality_failed';
  const ruleOutcomes: WhatIfTriggerEvaluation['ruleOutcomes'][number][] = [];
  const unevaluatedRules = [];
  for (const rule of rules) {
    try {
      ruleOutcomes.push({
        ...trial.decide(rule),
        kind: rule.kind,
        label: rule.label,
        description: rule.description,
      });
    } catch (error) {
      if (
        !collectRuleErrors &&
        !structuralBreach &&
        !missingProof &&
        !(
          fieldTrial &&
          trigger.targetedRuleId &&
          rule.id !== trigger.targetedRuleId
        )
      )
        throw error;
      unevaluatedRules.push({
        ruleId: rule.id,
        label: rule.label,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const completionGap = trial.completionGap(ruleOutcomes);
  const targetedFailure = ruleOutcomes.find(
    ({ ruleId, kind, result }) =>
      ruleId === trigger.targetedRuleId && result === (kind === 'breach'),
  );
  const reviewRef =
    trigger.category === 'deficit' && trigger.hypothesis.replay?.through;
  const adjudication =
    reviewRef &&
    targetedFailure &&
    trial.attempts.at(-1)?.stepRef === reviewRef &&
    trial.attempts.every(({ ok }) => ok)
      ? {
          stepRef: reviewRef,
          acceptedStepRefs: trial.attempts.flatMap(({ stepRef }) =>
            stepRef ? [stepRef] : [],
          ),
        }
      : undefined;
  return {
    trigger,
    ruleOutcomes,
    ...(unevaluatedRules.length > 0 && { unevaluatedRules }),
    ...(adjudication && { adjudication }),
    attempts: trial.attempts.map((result) =>
      whatIfAttempt(result, result.entityRef, result.entityLabel),
    ),
    completionGap,
    structuralBreach,
    breached:
      !!structuralBreach ||
      !!completionGap ||
      missingProof ||
      (fieldTrial && targetedFailure?.kind === 'completion') ||
      ruleOutcomes.some(({ kind, result }) => kind === 'breach' && result),
  };
}
