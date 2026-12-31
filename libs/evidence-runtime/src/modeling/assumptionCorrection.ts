import {
  analyzeCelExpression,
  celValueToJson,
  compileCelExpression,
} from '@evidence/cel';
import { indexStoryReview, type ModelDiff } from '@evidence/model-core';
import {
  canonicalStepRef,
  equalJsonData,
  isRecord,
  isRuleClockBinding,
  type Assumption,
  type DomainModelDocument as Document,
  type RuleAST,
  type Story,
} from '@evidence/schema';

export type AssumptionCorrection = { assumption: Assumption; choice: string };

type Quantity = { kind: 'duration' | 'CNY'; value: number };
interface RuleTerms {
  quantities: Quantity[];
  structure: unknown;
}

function quantitiesIn(choice: string): Quantity[] {
  const values: Quantity[] = [];
  choice = choice.normalize('NFKC').replace(/(?<=\d),(?=\d{3}(?:\D|$))/gu, '');
  for (const [, value, unit] of choice.matchAll(
    /([0-9]+(?:\.[0-9]+)?)\s*[-–]?\s*(小时|小時|hours?\b|hrs?\b|h\b|分钟|分鐘|minutes?\b|mins?\b|天|days?\b|元|人民币|CNY\b|RMB\b)/giu,
  )) {
    if (/^(元|人民币|CNY|RMB)$/iu.test(unit)) {
      values.push({ kind: 'CNY', value: Math.round(Number(value) * 100) });
    } else {
      const minutes = /^(天|day)/iu.test(unit)
        ? 1440
        : /^(分钟|分鐘|min)/iu.test(unit)
          ? 1
          : 60;
      values.push({ kind: 'duration', value: Number(value) * minutes });
    }
  }
  for (const [, value] of choice.matchAll(
    /(?:CNY|RMB|[¥￥])\s*([0-9]+(?:\.[0-9]+)?)/giu,
  ))
    values.push({ kind: 'CNY', value: Math.round(Number(value) * 100) });
  return values;
}

function ruleTerms(rule: RuleAST): RuleTerms {
  const quantities: Quantity[] = [];
  const compiled = compileCelExpression(rule.expression);
  type Node = typeof compiled.expr.ast;
  const valueOf = (node: Node) => {
    const part = compileCelExpression(
      rule.expression.slice(node.start, node.end),
    );
    if (part.identifiers().length) return;
    try {
      const value = celValueToJson(part.evaluate({}));
      if (
        isRecord(value) &&
        value.currency === 'CNY' &&
        typeof value.minorUnits === 'number'
      )
        return { kind: 'CNY' as const, value: value.minorUnits };
      if (
        typeof value === 'string' &&
        /^-?\d+(?:\.\d+)?s$/u.test(value) &&
        /^duration\s*\(/u.test(part.source)
      )
        return {
          kind: 'duration' as const,
          value: Number(value.slice(0, -1)) / 60,
        };
    } catch {
      // A subexpression without business inputs cannot be a constant term.
    }
    return undefined;
  };
  const visit = (node: Node): unknown => {
    switch (node.op) {
      case '<':
      case '<=':
      case '>':
      case '>=':
      case '==':
      case '!=':
      case '+':
      case '-':
      case '*':
      case '/':
      case '%': {
        return [
          node.op,
          ...node.args.map((operand) => {
            const term = valueOf(operand);
            if (!term) return visit(operand);
            quantities.push(term);
            return term.kind;
          }),
        ];
      }
      case '&&':
      case '||':
        return [node.op, ...node.args.map(visit)];
      case 'id':
        return rule.bindings[node.args] ?? node.args;
      case '.':
        return [node.op, visit(node.args[0]), node.args[1]];
      default:
        return rule.expression.slice(node.start, node.end);
    }
  };
  const structure = visit(compiled.expr.ast);
  return { quantities, structure };
}

function ruleEntities(rule: RuleAST): string[] {
  const ids: string[] = [];
  if (rule.trigger) {
    ids.push(rule.trigger.subjectRef);
    if (rule.trigger.requestRef) ids.push(rule.trigger.requestRef);
  }
  if (rule.target) ids.push(rule.target.entityRef);
  for (const binding of Object.values(rule.bindings))
    if ('ref' in binding) ids.push(binding.ref);
  return ids;
}

function changedPriceSamples(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown>,
  oldPrices: ReadonlySet<number>,
  witnesses: Set<number>,
) {
  for (const [field, value] of Object.entries(after)) {
    if (
      !isRecord(value) ||
      value.currency !== 'CNY' ||
      typeof value.minorUnits !== 'number'
    )
      continue;
    if (before) {
      const prior = before[field];
      if (
        !isRecord(prior) ||
        prior.currency !== 'CNY' ||
        typeof prior.minorUnits !== 'number' ||
        prior.minorUnits === value.minorUnits ||
        !oldPrices.has(prior.minorUnits)
      )
        continue;
    }
    witnesses.add(value.minorUnits);
  }
}

// Compare the complete authored operation, including actor, target, mode and scope.
function reviewable(story: Story) {
  const steps = story.scenes.flatMap(({ steps }) =>
    steps
      .filter((step) => step.kind === 'operation')
      .map((step) => ({
        ...step,
        targetActorRef:
          'targetActorRef' in step ? step.targetActorRef : undefined,
        basedOn: ('basedOn' in step && step.basedOn) || [],
        values: ('values' in step && step.values) || {},
        narration: 'narration' in step ? step.narration : undefined,
        provenance: 'provenance' in step ? step.provenance : undefined,
      })),
  );
  return { ...story, steps };
}

type ReviewStory = ReturnType<typeof reviewable>;
type ReviewStep = ReviewStory['steps'][number];

function stepFacts(step: ReviewStep) {
  const {
    narration,
    activity,
    sequence,
    provenance,
    expect,
    asOf,
    values,
    ...facts
  } = step;
  return facts;
}

/** A correction is about the targeted model, not a replacement note. Permit
 * surviving proofs outside the selected occurrence only on the changed rule's
 * actual operands, and newly introduced dependencies only when used in scope. */
export function matchesAssumptionCorrection(
  before: Document,
  after: Document,
  model: ModelDiff,
  { assumption, choice }: AssumptionCorrection,
): boolean {
  const scopes = new Map<string, Set<string> | null>();
  const entities = new Set<string>();
  const rules = new Set<string>();
  const stories = new Map<string, ReviewStory>();
  const afterStories = new Map<string, ReviewStory>();
  for (const { base, target } of model.stories) {
    if (base) stories.set(base.id, reviewable(base));
    if (target) afterStories.set(target.id, reviewable(target));
  }
  const declaredRules = new Set<string>();
  const review = indexStoryReview(before);
  for (const link of assumption.targetRefs) {
    const { storyId, entityIds, ruleIds } = link;
    const row = link.stepId && review.target(storyId, link.stepId);
    // A call-site correction may inform the rule, never authorize a shared template edit.
    const stepId = row && row.storyId === storyId ? row.stepId : link.stepId;
    if (row) {
      entities.add(row.entityRef);
      if (assumption.category === 'rights_direction') {
        entities.add(row.actorRef);
        if ('targetActorRef' in row.step && row.step.targetActorRef)
          entities.add(row.step.targetActorRef);
      }
    }
    if (!stepId) scopes.set(storyId, null);
    else if (scopes.get(storyId) !== null) {
      const steps = scopes.get(storyId) ?? new Set<string>();
      steps.add(stepId);
      scopes.set(storyId, steps);
    }
    for (const id of entityIds ?? []) entities.add(id);
    for (const id of ruleIds ?? []) declaredRules.add(id);
    for (const step of stories.get(storyId)?.steps ?? []) {
      if (stepId && step.id !== stepId) continue;
      entities.add(step.objectRef);
      if (assumption.category === 'rights_direction') {
        entities.add(step.actorRef);
        if (step.targetActorRef) entities.add(step.targetActorRef);
      }
    }
  }
  for (const rule of before.rules)
    if (
      declaredRules.has(rule.id) ||
      (!declaredRules.size && ruleEntities(rule).some((id) => entities.has(id)))
    )
      rules.add(rule.id);

  const addedEntities = new Set(
    model.entities
      .filter(({ changeType }) => changeType === 'added')
      .map(({ id }) => id),
  );
  const newDependencies = new Set<string>();
  const includeNew = (id: string) => {
    if (addedEntities.has(id)) newDependencies.add(id);
  };
  const addedSteps = new Map<string, Set<string>>();
  for (const amended of afterStories.values()) {
    const scope = scopes.get(amended.id);
    const prior = stories.get(amended.id);
    // Follow only explicit proof links, not other steps in the same contract.
    const anchors = new Set(
      scope ?? (scope === null ? prior?.steps.map(({ id }) => id) : []),
    );
    for (const { storyId, stepId, alias } of amended.prerequisites ?? []) {
      const upstream = scopes.get(storyId);
      if (
        upstream === null ||
        (upstream && (!stepId || upstream.has(stepId)))
      ) {
        for (const step of afterStories.get(storyId)?.steps ?? []) {
          if (upstream === null || upstream.has(step.id))
            anchors.add(canonicalStepRef(alias ?? storyId, step.id));
        }
      }
    }
    if (amended.forkedFrom && scopes.has(amended.forkedFrom.storyId)) {
      const { storyId, stepId } = amended.forkedFrom;
      const upstream = scopes.get(storyId);
      if (upstream === null || upstream?.has(stepId))
        anchors.add(canonicalStepRef(storyId, stepId));
    }
    if (!scopes.has(amended.id) && (prior || !anchors.size)) continue;
    const priorIds = new Set(prior?.steps.map(({ id }) => id));
    const additions = new Set<string>();
    for (const step of amended.steps) {
      const targeted = scope === null || scope?.has(step.id);
      const linkedAddition =
        !priorIds.has(step.id) &&
        (scope === null || step.basedOn.some((ref) => anchors.has(ref)));
      if (linkedAddition) {
        additions.add(step.id);
        anchors.add(step.id);
      }
      if (!targeted && !linkedAddition) continue;
      includeNew(step.objectRef);
      includeNew(step.actorRef);
      if (step.targetActorRef) includeNew(step.targetActorRef);
    }
    if (additions.size) addedSteps.set(amended.id, additions);
  }

  const priorAmounts = quantitiesIn(assumption.currentChoice);
  const amounts = quantitiesIn(choice).filter(
    (quantity) =>
      !priorAmounts.some(
        (old) => old.kind === quantity.kind && old.value === quantity.value,
      ),
  );
  const anchoredAmounts = new Map<string, RuleTerms>();
  const anchoredKinds = new Set<Quantity['kind']>();
  const oldPrices = new Set(
    priorAmounts.filter(({ kind }) => kind === 'CNY').map(({ value }) => value),
  );
  const newPrices = amounts.filter(({ kind }) => kind === 'CNY');
  if (amounts.length && priorAmounts.length)
    for (const rule of before.rules) {
      if (!rules.has(rule.id)) continue;
      const terms = ruleTerms(rule);
      for (const quantity of terms.quantities) {
        if (
          !amounts.some(({ kind }) => kind === quantity.kind) ||
          !priorAmounts.some(
            (old) => old.kind === quantity.kind && old.value === quantity.value,
          )
        )
          continue;
        anchoredAmounts.set(rule.id, terms);
        anchoredKinds.add(quantity.kind);
      }
    }
  if (anchoredKinds.size && (addedSteps.size || addedEntities.size))
    return false;
  const replacedKinds = new Set<Quantity['kind']>();
  const nextPrices = new Set<number>();
  const rulePrices = new Set<number>();
  const addedPrices = new Set<number>();
  const choiceKinds = new Set(priorAmounts.map(({ kind }) => kind));
  const ruleFields = new Map<string, Set<string>>();
  const clockSubjects = new Set<string>();
  let changedTerm = false;
  let changedBusinessFacts = false;
  let changedParties = false;
  for (const { id, base, target, fields, changeType } of model.rules) {
    if (changeType === 'unchanged') continue;
    const references = target && ruleEntities(target);
    if (
      !rules.has(id) &&
      (base ||
        !references?.some(
          (ref) => entities.has(ref) || newDependencies.has(ref),
        ))
    )
      return false;
    const changesTerm =
      !base ||
      !target ||
      fields?.some((field) =>
        ['expression', 'bindings', 'kind', 'target', 'trigger'].includes(field),
      );
    if (changesTerm) {
      const priorTerms = anchoredAmounts.get(id);
      const revised = target && ruleTerms(target);
      if (anchoredKinds.size) {
        // A quantitative choice may replace its old term, not add another
        // predicate over the same receipt or change how the decision is evaluated.
        if (
          !priorTerms ||
          !base ||
          !target ||
          !revised ||
          !equalJsonData(base.trigger, target.trigger) ||
          !equalJsonData(base.target, target.target)
        )
          return false;
        if (!equalJsonData(priorTerms.structure, revised.structure))
          return false;
        for (const [index, term] of revised.quantities.entries()) {
          const previous = priorTerms.quantities[index];
          if (equalJsonData(previous, term)) continue;
          if (
            previous.kind !== term.kind ||
            !priorAmounts.some(
              (value) =>
                value.kind === previous.kind && value.value === previous.value,
            ) ||
            !amounts.some(
              (value) => value.kind === term.kind && value.value === term.value,
            )
          )
            return false;
          replacedKinds.add(term.kind);
        }
      }
      const old =
        priorTerms?.quantities ?? (base ? ruleTerms(base).quantities : []);
      const next = revised?.quantities ?? [];
      for (const { kind, value } of next)
        if (
          kind === 'CNY' &&
          !old.some((term) => term.kind === 'CNY' && term.value === value)
        )
          rulePrices.add(value);
      // EML-created assumptions can share a step without sharing its business
      // term. Do not treat a changed price/deadline as a different decision
      // unless that decision explicitly names the rule or the quantity.
      if (!declaredRules.has(id) && !equalJsonData(old, next)) {
        const kinds = new Set([...old, ...next].map(({ kind }) => kind));
        if (
          (kinds.has('duration') &&
            assumption.category !== 'deadline_and_breach' &&
            !choiceKinds.has('duration')) ||
          (kinds.has('CNY') &&
            assumption.category !== 'pricing_and_derivation' &&
            !choiceKinds.has('CNY'))
        )
          return false;
      }
      changedTerm = true;
      if (target) {
        for (const ref of references ?? []) includeNew(ref);
        if (
          target.trigger &&
          Object.entries(target.bindings).some(([alias, binding]) =>
            isRuleClockBinding(alias, binding),
          )
        )
          clockSubjects.add(target.trigger.subjectRef);
        if (target.target) {
          const fields =
            ruleFields.get(target.target.entityRef) ?? new Set<string>();
          fields.add(target.target.attribute);
          ruleFields.set(target.target.entityRef, fields);
        }
        for (const { alias, attribute } of analyzeCelExpression({
          expression: target.expression,
          candidates: [],
        }).memberReads) {
          const binding = target.bindings[alias];
          if (!binding || !('ref' in binding)) continue;
          const fields = ruleFields.get(binding.ref) ?? new Set<string>();
          fields.add(attribute);
          ruleFields.set(binding.ref, fields);
        }
      }
    }
    if (
      fields?.includes('counterexamples') &&
      !changesTerm &&
      !declaredRules.has(id)
    )
      return false;
  }

  // A new proof can depend on another new definition (e.g. receipt → monthly
  // request → agreement), but sharing a pre-existing role is not in itself an anchor.
  const relationships = model.relationships.filter(
    ({ changeType }) => changeType !== 'unchanged',
  );
  const newEdges = new Map<string, string[]>();
  for (const { target } of relationships) {
    if (
      !target ||
      !addedEntities.has(target.sourceRef) ||
      !addedEntities.has(target.targetRef)
    )
      continue;
    const targets = newEdges.get(target.sourceRef) ?? [];
    targets.push(target.targetRef);
    newEdges.set(target.sourceRef, targets);
  }
  for (const source of newDependencies)
    for (const dependency of newEdges.get(source) ?? []) includeNew(dependency);
  for (const { base, target } of relationships) {
    const edge = (target ?? base)!;
    if (
      ![edge.sourceRef, edge.targetRef].some(
        (ref) => entities.has(ref) || newDependencies.has(ref),
      ) ||
      [edge.sourceRef, edge.targetRef].some(
        (ref) => addedEntities.has(ref) && !newDependencies.has(ref),
      )
    )
      return false;
    if (
      !base ||
      !target ||
      !equalJsonData(base.representativeRefs, target.representativeRefs)
    ) {
      changedBusinessFacts = true;
      if (
        edge.kind === 'plays_role' ||
        edge.kind === 'signs' ||
        !equalJsonData(
          base?.representativeRefs ?? [],
          target?.representativeRefs ?? [],
        )
      )
        changedParties = true;
    }
  }
  const dependencyContexts = new Set<string>();
  for (const { id, base, target, fields, changeType } of model.entities) {
    if (changeType === 'unchanged') continue;
    if (!entities.has(id) && !newDependencies.has(id)) return false;
    if (target && target.category !== 'context' && !entities.has(id))
      dependencyContexts.add(target.contextRef);
    if (
      fields?.some((field) =>
        ['attributes', 'kind', 'contextRef'].includes(field),
      )
    )
      changedBusinessFacts = true;
    if (
      base?.category === 'evidence' &&
      target?.category === 'evidence' &&
      (!equalJsonData(base.roleRefs, target.roleRefs) ||
        base.responsibleRoleRef !== target.responsibleRoleRef ||
        !equalJsonData(base.callbackRoleRefs, target.callbackRoleRefs))
    )
      changedParties = true;
  }
  for (const { id, fields, changeType } of model.contexts) {
    if (changeType === 'unchanged') continue;
    if (
      !(changeType === 'added' && dependencyContexts.has(id)) &&
      !(
        fields?.every((field) => field === 'rootRefs') &&
        after.entities.some(
          (entity) =>
            entity.category === 'context' &&
            entity.id === id &&
            entity.rootRefs?.some((root) => newDependencies.has(root)),
        )
      )
    )
      return false;
  }

  const sampleFieldsMatch = (
    workObjectRef: string,
    previous: Record<string, unknown>,
    values: Record<string, unknown>,
  ) => {
    const fields = ruleFields.get(workObjectRef);
    return [
      ...new Set([...Object.keys(previous), ...Object.keys(values)]),
    ].every(
      (field) =>
        fields?.has(field) || equalJsonData(previous[field], values[field]),
    );
  };
  const matchesRuleSample = (
    prior: ReviewStep | undefined,
    step: ReviewStep,
  ) => {
    if (
      !prior ||
      (!clockSubjects.has(step.objectRef) && prior.asOf !== step.asOf)
    )
      return false;
    const { values, asOf: _asOf, ...fact } = step;
    const { values: previous, asOf: _previousTime, ...oldFact } = prior;
    return (
      equalJsonData(oldFact, fact) &&
      sampleFieldsMatch(step.objectRef, previous, values)
    );
  };
  for (const { id, fields, changeType } of model.stories) {
    if (changeType === 'unchanged') continue;
    const old = stories.get(id);
    const updated = afterStories.get(id);
    // Correcting one decision cannot silently add, remove or rebind calls or prose.
    if (updated) {
      const remaining = (story: Story) =>
        story.scenes.flatMap(({ id, title, steps }) =>
          steps
            .filter((step) => step.kind !== 'operation')
            .map((step) => ({ sectionId: id, title, step })),
        );
      if (!equalJsonData(old ? remaining(old) : [], remaining(updated)))
        return false;
    }
    const scope = scopes.get(id);
    const additions = addedSteps.get(id);
    if (!old || !updated) {
      if (!updated || updated.steps.some(({ id }) => !additions?.has(id)))
        return false;
      for (const step of updated.steps)
        changedPriceSamples(undefined, step.values, oldPrices, addedPrices);
      changedBusinessFacts = true;
      continue;
    }
    if (
      !scopes.has(id) &&
      fields.some((field) => field !== 'scenes' && field !== 'fixtures')
    )
      return false;
    const previous = new Map<string, ReviewStep>();
    for (const step of old.steps) previous.set(step.id, step);
    for (const step of updated.steps) {
      const prior = previous.get(step.id);
      previous.delete(step.id);
      if (equalJsonData(prior, step)) continue;
      if (!prior && additions?.has(step.id)) {
        changedPriceSamples(undefined, step.values, oldPrices, addedPrices);
        changedBusinessFacts = true;
        continue;
      }
      if (scope === null || scope?.has(step.id)) {
        if (anchoredKinds.size && !matchesRuleSample(prior, step)) return false;
        if (prior) {
          if (!equalJsonData(stepFacts(prior), stepFacts(step)))
            changedBusinessFacts = true;
          if (
            prior.actorRef !== step.actorRef ||
            prior.targetActorRef !== step.targetActorRef
          )
            changedParties = true;
          if (!changedTerm && !declaredRules.size)
            changedPriceSamples(
              prior.values,
              step.values,
              oldPrices,
              nextPrices,
            );
        }
        continue;
      }
      if (!matchesRuleSample(prior, step)) return false;
    }
    for (const step of previous.values()) {
      if (scope !== null && !scope?.has(step.id)) return false;
      changedBusinessFacts = true;
    }
    if (fields.includes('fixtures')) {
      const previous = new Map(
        old.fixtures?.map((fixture) => [fixture.id, fixture]),
      );
      for (const fixture of updated.fixtures ?? []) {
        const prior = previous.get(fixture.id);
        previous.delete(fixture.id);
        if (equalJsonData(prior, fixture)) continue;
        if (scope === null || (scope && entities.has(fixture.workObjectRef))) {
          if (prior && !changedTerm && !declaredRules.size)
            changedPriceSamples(
              prior.values,
              fixture.values,
              oldPrices,
              nextPrices,
            );
          continue;
        }
        if (
          !prior ||
          !equalJsonData({ ...prior, values: fixture.values }, fixture) ||
          !sampleFieldsMatch(
            fixture.workObjectRef,
            prior.values,
            fixture.values,
          )
        )
          return false;
      }
      if (previous.size && scope !== null) return false;
      if (previous.size) changedBusinessFacts = true;
    }
  }
  // Any automatic reopening is checked separately with the existing protected
  // dispute policy. The correction cannot open or rewrite other review records.
  for (const dispute of after.disputes ?? []) {
    const prior = before.disputes?.find(({ id }) => id === dispute.id);
    if (!prior || !equalJsonData({ ...prior, status: dispute.status }, dispute))
      return false;
  }
  if ((before.disputes?.length ?? 0) !== (after.disputes?.length ?? 0))
    return false;
  if (
    !equalJsonData(
      before.assumptions?.filter(({ id }) => id !== assumption.id),
      after.assumptions?.filter(({ id }) => id !== assumption.id),
    )
  )
    return false;
  if (assumption.category === 'rights_direction' && !changedParties)
    return false;
  if (
    assumption.category === 'evidence_sufficiency' &&
    !declaredRules.size &&
    !changedBusinessFacts
  )
    return false;
  for (const kind of anchoredKinds) if (!replacedKinds.has(kind)) return false;
  if (
    !anchoredKinds.has('CNY') &&
    newPrices.length &&
    (oldPrices.size || assumption.category === 'pricing_and_derivation')
  )
    return newPrices.some(
      ({ value }) =>
        rulePrices.has(value) ||
        nextPrices.has(value) ||
        addedPrices.has(value),
    );
  return (
    changedTerm ||
    changedParties ||
    (!declaredRules.size && changedBusinessFacts)
  );
}
