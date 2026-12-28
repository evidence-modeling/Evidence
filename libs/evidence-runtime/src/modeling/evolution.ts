import {
  classifyBusinessVariations,
  createStoryIndex,
  variationExamples,
  type BusinessVariationFinding,
  type FlowScenarioTrace,
  type StoryIndex,
} from '@evidence/model-core';
import type {
  AuthoringPlan,
  VariationKind,
} from '@evidence/model-core/change-plan';
import {
  equalJsonData,
  type DomainModelDocument,
  type EntityAST,
} from '@evidence/schema';

type EvolutionTarget =
  | { kind: 'variation'; variationKind?: VariationKind }
  | {
      kind: 'comparison';
      comparisonFlowId: string;
      variationKind?: VariationKind;
    };

interface EvolutionSignals {
  conditionOrBranch: {
    kind: FlowScenarioTrace['kind'];
    includesException: boolean;
    rules: { id: string; label: string; kind: string }[];
  };
  channel: { id: string; title?: string; kind?: string }[];
  implementationRole: { id: string; label: string }[];
  thirdPartyContract: { id: string; title?: string; kind?: string }[];
  billingPeriod: { timedInputs: { entityId: string; field: string }[] };
  journey: { composed: boolean; stories: string[] };
}

function evolutionSignals(
  flow: FlowScenarioTrace,
  index: StoryIndex,
): EvolutionSignals {
  const { graph } = index;
  const objects = new Set(flow.steps.map(({ entityId }) => entityId));
  const contexts = new Set(flow.involvedContextRefs);
  if (flow.primaryContextRef) contexts.add(flow.primaryContextRef);
  const contextKinds = [...contexts].slice(0, 8).map((id) => {
    const entity = graph.getEntity(id);
    return { id, title: entity?.label.slice(0, 160), kind: entity?.kind };
  });
  const evidenceRoles = new Map<string, { id: string; label: string }>();
  const rules = new Map<string, { id: string; label: string; kind: string }>();
  const timedInputs: { entityId: string; field: string }[] = [];
  for (const id of objects) {
    for (const edge of graph.outgoing(id)) {
      if (evidenceRoles.size >= 8) break;
      if (
        (edge.flowKind ?? 'primary') !== 'primary' ||
        (edge.kind !== 'references' && edge.kind !== 'plays_role')
      )
        continue;
      const role = graph.getEntity(edge.targetRef);
      if (role?.category === 'role' && role.kind === 'evidence')
        evidenceRoles.set(role.id, {
          id: role.id,
          label: role.label.slice(0, 160),
        });
    }
    for (const rule of graph.rulesAffecting(id)) {
      if (rules.size >= 8) break;
      rules.set(rule.id, {
        id: rule.id,
        label: rule.label.slice(0, 160),
        kind: rule.kind,
      });
    }
    for (const { name, valueType } of graph.getEntity(id)?.attributes ?? []) {
      if (timedInputs.length >= 8) break;
      if (
        valueType === 'timestamp' ||
        valueType === 'duration' ||
        valueType === 'date'
      )
        timedInputs.push({ entityId: id, field: name });
    }
  }
  return {
    conditionOrBranch: {
      kind: flow.kind,
      includesException: !!flow.exception,
      rules: [...rules.values()],
    },
    channel: contextKinds.filter(({ kind }) => kind === 'pre_contract'),
    implementationRole: [...evidenceRoles.values()],
    thirdPartyContract: contextKinds.filter(({ kind }) => kind === 'contract'),
    billingPeriod: { timedInputs },
    journey: {
      composed: !!flow.journey,
      stories: [...new Set(flow.steps.map(({ storyId }) => storyId))].slice(
        0,
        8,
      ),
    },
  };
}

export interface EvolutionReviewContext {
  baseFlowId: string;
  baseStoryId: string;
  comparisonFlowId?: string;
  variationKind?: VariationKind;
  findings?: readonly BusinessVariationFinding[];
  dimensions: {
    baseline: EvolutionSignals;
    comparison?: EvolutionSignals;
    sample?: {
      timingsDiffer: boolean;
      changedFields: string[];
      sameWorkObjects: boolean;
    };
  };
}

export function resolveEvolutionContext(
  document: DomainModelDocument,
  baseFlowId: string | undefined,
  target: EvolutionTarget,
  index = createStoryIndex(document),
): EvolutionReviewContext {
  const base = index.flows.find(
    (flow) => flow.flowId === baseFlowId && flow.source === 'authored',
  );
  const storyId =
    document.journeys.find(({ id }) => id === baseFlowId)?.rootStoryId ??
    baseFlowId;
  if (
    !base ||
    !storyId ||
    !document.stories.some(
      ({ id, kind }) => id === storyId && kind !== 'breach_branch',
    )
  )
    throw Error('review.target_stale');
  const dimensions: EvolutionReviewContext['dimensions'] = {
    baseline: evolutionSignals(base, index),
  };
  let findings: EvolutionReviewContext['findings'];
  if (target.kind === 'comparison') {
    const comparison = index.flows.find(
      ({ flowId }) => flowId === target.comparisonFlowId,
    );
    if (
      !comparison ||
      !variationExamples(document, index.flows, base.flowId).some(
        ({ id }) => id === comparison.flowId,
      )
    )
      throw Error('review.target_stale');
    dimensions.comparison = evolutionSignals(comparison, index);
    // Only compare the two selected traces. Keep structural findings ahead of sample detail.
    findings = classifyBusinessVariations({
      baseline: base,
      comparison,
      index,
    });
    if (findings.length > 16) findings = findings.slice(0, 16);
    const changedFields = new Set<string>();
    let timingsDiffer = false;
    const sameWorkObjects =
      base.steps.length === comparison.steps.length &&
      base.steps.every(
        (step, i) => step.entityId === comparison.steps[i].entityId,
      );
    if (sameWorkObjects) {
      for (const [i, step] of base.steps.entries()) {
        const other = comparison.steps[i];
        timingsDiffer ||= step.asOf !== other.asOf;
        for (const name of [
          ...Object.keys(step.values),
          ...Object.keys(other.values),
        ])
          if (!equalJsonData(step.values[name], other.values[name]))
            changedFields.add(name);
        if (changedFields.size >= 8 && timingsDiffer) break;
      }
    }
    dimensions.sample = {
      timingsDiffer,
      sameWorkObjects,
      changedFields: [...changedFields].slice(0, 8),
    };
  }
  return {
    baseFlowId: base.flowId,
    baseStoryId: storyId,
    ...(target.variationKind && { variationKind: target.variationKind }),
    ...(target.kind === 'comparison' && {
      comparisonFlowId: target.comparisonFlowId,
      findings,
    }),
    dimensions,
  };
}

function preservesRows<T extends { id: string }>(
  before: readonly T[],
  after: readonly T[],
  equal: (left: T, right: T) => boolean = equalJsonData,
) {
  if (before === after) return true;
  const next = new Map(after.map((row) => [row.id, row]));
  return before.every((row) => {
    const other = next.get(row.id);
    return other !== undefined && equal(row, other);
  });
}

function preservesEntities(
  before: readonly EntityAST[],
  after: readonly EntityAST[],
) {
  if (before === after) return true;
  const known = new Set(before.map(({ id }) => id));
  const added = new Map(
    after
      .filter(({ id }) => !known.has(id))
      .map((entity) => [entity.id, entity]),
  );
  return preservesRows(before, after, (left, right) => {
    if (equalJsonData(left, right)) return true;
    if (left.category !== 'context' || right.category !== 'context')
      return false;
    const { rootRefs: oldRoots = [], ...oldContext } = left;
    const { rootRefs: newRoots = [], ...newContext } = right;
    // New participants are automatically appended to their domain's roots.
    return (
      equalJsonData(oldContext, newContext) &&
      oldRoots.every((id, i) => newRoots[i] === id) &&
      newRoots.slice(oldRoots.length).every((id) => {
        const item = added.get(id);
        return item?.category === 'participant' && item.contextRef === right.id;
      })
    );
  });
}

function sampleShape(flow: FlowScenarioTrace) {
  const refs = new Map(flow.steps.map(({ ref }, i) => [ref, i]));
  return flow.steps.map((step) => ({
    entityId: step.entityId,
    actorRef: step.actorRef,
    targetActorRef: step.targetActorRef,
    activity: step.activity,
    asOf: step.asOf,
    values: step.values,
    basedOn: step.basedOn.map((ref) => refs.get(ref) ?? ref),
  }));
}

function evolutionClosure(
  index: StoryIndex,
  flows: readonly (FlowScenarioTrace | undefined)[],
  existing: ReadonlySet<string>,
  inversionRefs: readonly (string | undefined)[],
) {
  const stories = new Set<string>();
  const workObjects = new Set<string>();
  const contexts = new Set<string>();
  const entities = new Set<string>();
  for (const flow of flows) {
    if (!flow) continue;
    if (flow.primaryContextRef) contexts.add(flow.primaryContextRef);
    for (const id of flow.involvedContextRefs) contexts.add(id);
    for (const step of flow.steps) {
      stories.add(step.storyId);
      workObjects.add(step.entityId);
      entities.add(step.actorRef);
      if (step.targetActorRef) entities.add(step.targetActorRef);
      if (step.responsibleRoleRef) entities.add(step.responsibleRoleRef);
    }
    for (const fixture of flow.fixtures) {
      stories.add(fixture.storyId);
      workObjects.add(fixture.entityId);
    }
  }
  for (const id of contexts) entities.add(id);
  for (const id of workObjects) entities.add(id);
  for (const id of inversionRefs) if (id) entities.add(id);
  for (const id of entities) {
    const entity = index.graph.getEntity(id);
    if (!entity || entity.category === 'context') continue;
    entities.add(entity.contextRef);
    if (entity.category === 'role' && entity.kind === 'party')
      for (const relationship of index.graph.incoming(id))
        if (relationship.kind === 'plays_role')
          entities.add(relationship.sourceRef);
    if (existing.has(id) || entity.category !== 'evidence') continue;
    for (const role of entity.roleRefs ?? []) entities.add(role);
    for (const role of entity.callbackRoleRefs ?? []) entities.add(role);
    if (entity.responsibleRoleRef) entities.add(entity.responsibleRoleRef);
    for (const relationship of index.graph.outgoing(id))
      if (
        relationship.kind === 'references' &&
        (relationship.flowKind ?? 'primary') === 'primary'
      )
        entities.add(relationship.targetRef);
    for (const { source } of entity.attributes ?? []) {
      if (source?.kind === 'reference') entities.add(source.entityRef);
      if (source?.kind === 'capability-output') entities.add(source.roleRef);
    }
  }
  return { stories, workObjects, contexts, entities };
}

/** Check actual prepared data, not a description or model-supplied write set. */
export function validateEvolutionWrite(
  before: DomainModelDocument,
  after: DomainModelDocument,
  plan: AuthoringPlan,
  evolution: EvolutionReviewContext,
): string | undefined {
  const links = plan.commands.flatMap(({ command }) =>
    command.op === 'spawn_variation' ? [command] : [],
  );
  const inversions = plan.commands.flatMap(({ command }) =>
    command.op === 'invert_dependency' ? [command] : [],
  );
  const authorizedInversion =
    evolution.variationKind === 'roleify_and_invert_dependency';
  if (
    links.length > 1 ||
    inversions.length !== (authorizedInversion ? 1 : 0) ||
    (!links.length && !authorizedInversion) ||
    links.some(
      (link) =>
        link.sourceStoryId !== evolution.baseStoryId ||
        link.variationKind !== evolution.variationKind,
    )
  )
    return 'review.evolution_scope';

  if (
    !preservesRows(before.stories, after.stories) ||
    !preservesRows(before.journeys, after.journeys) ||
    !preservesEntities(before.entities, after.entities) ||
    !preservesRows(before.rules, after.rules) ||
    !preservesRows(before.assumptions ?? [], after.assumptions ?? []) ||
    !preservesRows(before.disputes ?? [], after.disputes ?? [])
  )
    return 'review.evolution_baseline_changed';

  const prior = createStoryIndex(before);
  const next = createStoryIndex(after);
  const base = prior.flows.find(
    ({ flowId }) => flowId === evolution.baseFlowId,
  );
  const retained = next.flows.find(
    ({ flowId }) => flowId === evolution.baseFlowId,
  );
  if (
    !base?.steps.length ||
    base.fragment ||
    !retained ||
    base.traceDigest !== retained.traceDigest
  )
    return 'review.evolution_baseline_changed';
  const previousRules = new Set(before.rules.map(({ id }) => id));
  for (const id of new Set(base.steps.map(({ entityId }) => entityId)))
    if (next.graph.rulesAffecting(id).some(({ id }) => !previousRules.has(id)))
      return 'review.evolution_baseline_changed';

  const link = links[0];
  const variant =
    link && next.flows.find(({ flowId }) => flowId === link.storyId);
  const linkedJourney = link?.journeyId
    ? after.journeys.find(({ id }) => id === link.journeyId)
    : undefined;
  const journey =
    linkedJourney &&
    next.flows.find(({ flowId }) => flowId === linkedJourney.id);
  if (
    after.journeys.length !==
    before.journeys.length + (link?.journeyId ? 1 : 0)
  )
    return 'review.evolution_scope';
  if (link) {
    const tag = `variation:${evolution.baseStoryId}`;
    if (
      !variant?.steps.length ||
      variant.fragment ||
      !after.stories
        .find(({ id }) => id === link.storyId)
        ?.tags?.includes(tag) ||
      (link.journeyId &&
        (!journey ||
          !after.journeys
            .find(({ id }) => id === link.journeyId)
            ?.tags?.includes(tag)))
    )
      return 'review.evolution_example_required';
    if (
      equalJsonData(sampleShape(base), sampleShape(variant)) &&
      (!journey || equalJsonData(sampleShape(base), sampleShape(journey)))
    )
      return 'review.evolution_distinct_example_required';
  }

  const existingEntities = new Set(before.entities.map(({ id }) => id));
  const nextEdges = new Map(after.relationships.map((edge) => [edge.id, edge]));
  const oldEdges = new Set(before.relationships.map(({ id }) => id));
  const inversion = inversions[0];
  const targetId =
    inversion &&
    after.entities.find(
      ({ id, key }) =>
        id === inversion.targetConfirmationRef ||
        key === inversion.targetConfirmationRef,
    )?.id;
  const providerId =
    inversion &&
    after.entities.find(
      ({ id, key }) =>
        id === inversion.providerConfirmationRef ||
        key === inversion.providerConfirmationRef,
    )?.id;
  let removedDirect = false;
  for (const edge of before.relationships) {
    const retained = nextEdges.get(edge.id);
    if (equalJsonData(edge, retained)) continue;
    if (
      !retained &&
      edge.kind === 'references' &&
      (edge.flowKind ?? 'primary') === 'primary' &&
      targetId === edge.sourceRef &&
      providerId === edge.targetRef
    ) {
      removedDirect = true;
      continue;
    }
    return 'review.evolution_baseline_changed';
  }
  if (inversion) {
    const comparison =
      evolution.comparisonFlowId &&
      next.flows.find(({ flowId }) => flowId === evolution.comparisonFlowId);
    if (
      !targetId ||
      !providerId ||
      !base.steps.some(({ entityId }) => entityId === targetId) ||
      (variant &&
        !variant.steps.some(({ entityId }) => entityId === providerId)) ||
      (journey &&
        !journey.steps.some(({ entityId }) => entityId === targetId)) ||
      (!variant &&
        comparison &&
        !comparison.steps.some(({ entityId }) => entityId === providerId)) ||
      (!variant && !comparison && !existingEntities.has(providerId))
    )
      return 'review.evolution_scope';
  }
  const receivingRoles = new Set<string>();
  const providerRoles = new Set<string>();
  const baselineObjects = new Set(base.steps.map(({ entityId }) => entityId));
  const receivingEntity = targetId ? next.graph.getEntity(targetId) : undefined;
  const receivingContext =
    receivingEntity?.category === 'evidence'
      ? receivingEntity.contextRef
      : undefined;
  const reused =
    inversion?.socket.mode === 'reuse' ? inversion.socket.ref : undefined;
  let addedSocket: string | undefined;
  for (const edge of after.relationships) {
    const added = !oldEdges.has(edge.id);
    const primary = (edge.flowKind ?? 'primary') === 'primary';
    const role = next.graph.getEntity(edge.targetRef);
    const socket =
      role?.category === 'role' &&
      role.kind === 'evidence' &&
      role.contextRef === receivingContext &&
      (!reused || role.id === reused || role.key === reused);
    const receiver =
      socket &&
      primary &&
      edge.kind === 'references' &&
      edge.sourceRef === targetId;
    const provider =
      socket &&
      primary &&
      edge.kind === 'plays_role' &&
      edge.sourceRef === providerId;
    if (receiver) receivingRoles.add(edge.targetRef);
    if (provider) providerRoles.add(edge.targetRef);
    if (!added) continue;
    if (receiver || provider) {
      if (addedSocket && addedSocket !== edge.targetRef)
        return 'review.evolution_scope';
      addedSocket = edge.targetRef;
    } else if (
      edge.kind === 'plays_role' &&
      role?.category === 'role' &&
      role.kind === 'evidence'
    ) {
      // An ordinary variant may use an existing binding, not introduce another provider.
      return 'review.evolution_scope';
    } else if (
      baselineObjects.has(edge.sourceRef) ||
      (existingEntities.has(edge.sourceRef) &&
        existingEntities.has(edge.targetRef))
    )
      return 'review.evolution_baseline_changed';
  }
  if (
    inversion &&
    (addedSocket
      ? !receivingRoles.has(addedSocket) || !providerRoles.has(addedSocket)
      : !removedDirect ||
        ![...receivingRoles].some((id) => providerRoles.has(id)))
  )
    return 'review.evolution_dependency_required';

  const { stories, entities, contexts, workObjects } = evolutionClosure(
    next,
    [variant, journey],
    existingEntities,
    [targetId, providerId, addedSocket],
  );
  if (link) stories.add(link.storyId);
  if (linkedJourney) stories.add(linkedJourney.rootStoryId);
  const oldStories = new Set(before.stories.map(({ id }) => id));
  const oldAssumptions = new Set(before.assumptions?.map(({ id }) => id));
  const oldDisputes = new Set(before.disputes?.map(({ id }) => id));
  if (
    after.stories.some(({ id }) => !oldStories.has(id) && !stories.has(id)) ||
    after.entities.some(
      (entity) =>
        !existingEntities.has(entity.id) &&
        (!entities.has(entity.id) ||
          (entity.category === 'context' &&
            entity.kind === 'contract' &&
            !contexts.has(entity.id))),
    ) ||
    after.relationships.some(
      (edge) =>
        !oldEdges.has(edge.id) &&
        (!entities.has(edge.sourceRef) || !entities.has(edge.targetRef)),
    ) ||
    after.rules.some(
      (rule) =>
        !previousRules.has(rule.id) &&
        !workObjects.has(
          rule.target?.entityRef ?? rule.trigger?.subjectRef ?? '',
        ),
    ) ||
    after.assumptions?.some(
      (item) =>
        !oldAssumptions.has(item.id) &&
        item.targetRefs.some(
          ({ storyId }) => oldStories.has(storyId) || !stories.has(storyId),
        ),
    ) ||
    after.disputes?.some(
      (item) =>
        !oldDisputes.has(item.id) &&
        (!item.fieldTarget ||
          oldStories.has(item.fieldTarget.targetStepRef.storyId) ||
          !stories.has(item.fieldTarget.targetStepRef.storyId) ||
          item.evidenceChain.some(
            ({ stepRef }) => !stories.has(stepRef.storyId),
          )),
    )
  )
    return 'review.evolution_scope';
  return undefined;
}

export const EVOLUTION_REVIEW_INSTRUCTIONS = `【比较与演进】先说不变的权责、凭证与结果，再说有依据的差异。findings 是已选例子的差异建议（retain 保留，reuse 复用；潜在抽象或独立合同仍需核对业务依据），dimensions 是粗略线索。两者都不授权改动，也不证明实际交易。observed 只是未标模拟的样本；simulated 的值和时间不构成新条款或替代做法。用户明确说明的现行约定或替换要求优先于演练值，但不等于已发生的凭证。没有实际差异、明确替换或只读分析请求时，不主动找变体或提议抽象。按材料选择最小层次：
- 只换输入、金额、时间或渠道值：保留合同、规则和角色，用独立故事的本地步骤与样本值；新数据不是新条款。
- 已有条件/业务分支：让第二例走实际成立的路线，分别讲清放行或拒收结果。需要演示被守卫拦下的尝试时，用 what_if；要保存拒收后的例子，只记录已定义的拒收动作或凭证，不让被拒的办理冒充成功，也不改原规则或借原例的历史分叉。
- 渠道：区分同一合同的接收方式和真正的签约前协商。在门店或快递收件地点变化，不等于有独立快递服务合同；确有询价报价协商且明确选择 pre_contract 时，才用签约前上下文。
- 职责不变而实现确实不同：先复用已有角色或稳定引用。只有用户明确授权 roleify_and_invert_dependency 时，才用 InvertDependency 把接收方已经认可的不同合同履约确认接到同一凭证角色；已有角色就复用，否则在确切的直连上抽取。保留原承担责任的一方。
- 能力或独立合同：本方的公式仍是规则，传话仍是工具。另有明确职责分工、外部结果或回调时，查 roles 指南核对对应接口；只有明确的当事方、独立义务与产出凭证才建独立合同。稳定的跨合同依赖可直接引用，不必抽成合同角色；只有确实要替换同一依赖才考虑角色槽。
- 账期：先分辨发生时点、归属周期、出账时点与费率。只是换周期样本就不用新合同或新计价规则；实际变化以有依据的账期条款表示。
- 旅程：只有实际前置、替换或编排变化才增加 Journey/Use；可组合已有独立故事，不改原旅程。
提问、比较或建议只读。明确新增第二例才保存：查 review 指南，用全新的 Story 和可单独回放的 Perform 步骤，模拟标记 provenance:"simulation"，不借原故事的步骤或历史值冒充新原件；用 Variation(原故事, 新故事, {}) 持久登记对照，需要时加 options.kind 或 options.journey。原故事、原样本与已确认口径照旧。一次 apply，普通保存不另批；只有实际回执才能确认两例已保存或通过正式回放。`;
