import {
  analyzeBusinessVariations,
  createStoryIndex,
  indexStorySteps,
  uniqueMatch,
  variationExamples,
  type BusinessRoleSignal,
  type BusinessVariationFinding,
  type BusinessVariationFocus,
  type BusinessVariationReference,
  type FlowScenarioTrace,
  type FlowStepTrace,
  type SelectedFulfillmentRoute,
  type StoryIndex,
} from '@evidence/model-core';
import type {
  AuthoringPlan,
  VariationKind,
} from '@evidence/model-core/change-plan';
import {
  canonicalStepRef,
  equalJsonData,
  isContractContext,
  isFulfillmentConfirmation,
  type DomainModelDocument,
  type EntityAST,
  type RuleAST,
} from '@evidence/schema';
import { coveringAuthoredJourneys } from './fragmentCoverage.js';

type EvolutionTarget =
  | { kind: 'variation'; variationKind?: VariationKind }
  | {
      kind: 'comparison';
      comparisonFlowId: string;
      variationKind?: VariationKind;
    };

const MAX_SIGNALS = 8;

type ContextSignal = {
  id: string;
  title: string;
  kind: 'pre_contract' | 'contract';
};

interface EvolutionSignals {
  conditionOrBranch: {
    kind: FlowScenarioTrace['kind'];
    includesException: boolean;
    rules: { id: string; label: string; kind: string }[];
  };
  channel: ContextSignal[];
  implementationRole: readonly BusinessRoleSignal[];
  contractContexts: ContextSignal[];
  thirdPartyContract: BusinessVariationReference[];
  billingPeriod: { timedInputs: { entityId: string; field: string }[] };
  journey: { composed: boolean; stories: string[] };
}

function evolutionSignals(
  flow: FlowScenarioTrace,
  index: StoryIndex,
  side: 'baseline' | 'comparison',
  roles: readonly BusinessRoleSignal[],
  findings: readonly BusinessVariationFinding[],
  focus: FlowStepTrace | undefined,
): EvolutionSignals {
  const { graph } = index;
  const objects = new Set<string>();
  const contexts = new Set<string>();
  const rules = new Map<string, { id: string; label: string; kind: string }>();
  const externalContracts = new Map<string, BusinessVariationReference>();
  const addRule = (rule: RuleAST | undefined) => {
    if (
      !rule ||
      rule.kind === 'derivation' ||
      rules.size >= MAX_SIGNALS ||
      graph.hasDuplicateRule(rule.id)
    )
      return;
    rules.set(rule.id, {
      id: rule.id,
      label: rule.label.slice(0, 160),
      kind: rule.kind,
    });
  };
  if (focus) {
    objects.add(focus.entityId);
    if (focus.contextRef) contexts.add(focus.contextRef);
  }
  for (const finding of findings) {
    const ref = finding[side];
    if (!ref || finding.kind === 'data') continue;
    objects.add(ref.entityId);
    if (ref.contextId) contexts.add(ref.contextId);
    if (ref.ruleId) addRule(graph.getRule(ref.ruleId));
    if (
      finding.kind === 'contract' &&
      ref.contractId &&
      externalContracts.size < MAX_SIGNALS &&
      !externalContracts.has(ref.contractId)
    )
      externalContracts.set(ref.contractId, ref);
  }
  if (flow.primaryContextRef) contexts.add(flow.primaryContextRef);
  for (const context of flow.involvedContextRefs) contexts.add(context);
  const channel: ContextSignal[] = [];
  const contractContexts: ContextSignal[] = [];
  for (const id of contexts) {
    const entity = graph.getEntity(id);
    if (entity?.category !== 'context') continue;
    const { kind } = entity;
    if (kind !== 'pre_contract' && kind !== 'contract') continue;
    const group = kind === 'pre_contract' ? channel : contractContexts;
    if (group.length < MAX_SIGNALS)
      group.push({ id, title: entity.label.slice(0, 160), kind });
  }
  for (const { entityId } of flow.steps) objects.add(entityId);
  const timedInputs: { entityId: string; field: string }[] = [];
  for (const id of objects) {
    if (rules.size >= MAX_SIGNALS && timedInputs.length >= MAX_SIGNALS) break;
    if (rules.size < MAX_SIGNALS) {
      for (const rule of graph.rulesAffecting(id)) {
        if (rules.size >= MAX_SIGNALS) break;
        if (rule.trigger?.subjectRef && objects.has(rule.trigger.subjectRef))
          addRule(rule);
      }
    }
    if (timedInputs.length < MAX_SIGNALS) {
      for (const { name, valueType } of graph.getEntity(id)?.attributes ?? []) {
        if (timedInputs.length >= MAX_SIGNALS) break;
        if (
          valueType === 'timestamp' ||
          valueType === 'duration' ||
          valueType === 'date'
        )
          timedInputs.push({ entityId: id, field: name });
      }
    }
  }
  return {
    conditionOrBranch: {
      kind: flow.kind,
      includesException: !!flow.exception,
      rules: [...rules.values()],
    },
    channel,
    implementationRole: roles,
    contractContexts,
    thirdPartyContract: [...externalContracts.values()],
    billingPeriod: { timedInputs },
    journey: {
      composed: !!flow.journey,
      stories: [...new Set(flow.steps.map(({ storyId }) => storyId))].slice(
        0,
        MAX_SIGNALS,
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
  selectedFindings?: readonly BusinessVariationFinding[];
  selectedFulfillment?: {
    baseline?: readonly SelectedFulfillmentRoute[];
    comparison?: readonly SelectedFulfillmentRoute[];
  };
  selectedSteps?: BusinessVariationFocus;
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
  focus?: BusinessVariationFocus,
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
  const comparison =
    target.kind === 'comparison'
      ? index.flows.find(({ flowId }) => flowId === target.comparisonFlowId)
      : undefined;
  if (
    target.kind === 'comparison' &&
    (!comparison ||
      !variationExamples(document, [base, comparison], base.flowId).length)
  )
    throw Error('review.target_stale');

  const selectedStep = (
    flow: FlowScenarioTrace | undefined,
    ref: string | undefined,
  ) => {
    if (!flow || !ref) return;
    let match: FlowStepTrace | undefined;
    for (const step of flow.steps) {
      if (step.ref !== ref) continue;
      if (match) return;
      match = step;
    }
    return match;
  };
  const baselineStep = selectedStep(base, focus?.baselineStepRef);
  const comparisonStep = selectedStep(comparison, focus?.comparisonStepRef);
  const { findings, baselineRoles, comparisonRoles, selectedFulfillment } =
    analyzeBusinessVariations({
      baseline: base,
      comparison,
      index,
      focus: {
        baselineStepRef: baselineStep?.ref,
        comparisonStepRef: comparisonStep?.ref,
      },
    });
  const dimensions: EvolutionReviewContext['dimensions'] = {
    baseline: evolutionSignals(
      base,
      index,
      'baseline',
      baselineRoles,
      findings,
      baselineStep,
    ),
  };
  const context: EvolutionReviewContext = {
    baseFlowId: base.flowId,
    baseStoryId: storyId,
    ...(target.variationKind && { variationKind: target.variationKind }),
    ...(selectedFulfillment && { selectedFulfillment }),
    dimensions,
  };
  if (focus?.baselineStepRef || focus?.comparisonStepRef) {
    if (
      (focus.baselineStepRef && !baselineStep) ||
      (focus.comparisonStepRef && !comparisonStep)
    )
      throw Error('review.target_stale');
    context.selectedSteps = focus;
  }
  if (!comparison || !comparisonRoles) return context;

  context.comparisonFlowId = comparison.flowId;
  context.findings = findings.slice(0, 16);
  dimensions.comparison = evolutionSignals(
    comparison,
    index,
    'comparison',
    comparisonRoles,
    findings,
    comparisonStep,
  );
  if (focus?.baselineStepRef || focus?.comparisonStepRef) {
    const selected: BusinessVariationFinding[] = [];
    for (const finding of findings) {
      const a = finding.baseline?.stepRef;
      const b = finding.comparison?.stepRef;
      if (
        (a && focus.baselineStepRef && a !== baselineStep?.ref) ||
        (b && focus.comparisonStepRef && b !== comparisonStep?.ref)
      )
        continue;
      if ((a && a === baselineStep?.ref) || (b && b === comparisonStep?.ref))
        selected.push(finding);
      if (selected.length >= MAX_SIGNALS) break;
    }
    context.selectedFindings = selected;
  }
  const changedFields = new Set<string>();
  let timingsDiffer = false;
  for (const finding of findings) {
    if (finding.signal === 'sample_clock_changed') timingsDiffer = true;
    if (
      finding.signal === 'sample_value_changed' &&
      finding.baseline?.attribute &&
      changedFields.size < MAX_SIGNALS
    )
      changedFields.add(finding.baseline.attribute);
    if (timingsDiffer && changedFields.size >= MAX_SIGNALS) break;
  }
  dimensions.sample = {
    timingsDiffer,
    sameWorkObjects:
      base.steps.length === comparison.steps.length &&
      base.steps.every(
        (step, i) => step.entityId === comparison.steps[i].entityId,
      ),
    changedFields: [...changedFields],
  };
  return context;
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

/** Follow the occurrence actually used, not all the providers configured for a role. */
function* usedConfirmations(
  index: StoryIndex,
  flow: FlowScenarioTrace,
  target: EntityAST & {
    category: 'evidence';
    kind: 'fulfillment_confirmation';
  },
) {
  const { graph } = index;
  const journey = flow.journey
    ? graph.document.journeys.find(({ id }) => id === flow.flowId)
    : undefined;
  const bindings = new Map(
    journey?.roleBindings.map((binding) => [
      canonicalStepRef(journey.rootStoryId, binding.slotStepRef),
      binding,
    ]),
  );
  const accepted = new Set(
    graph
      .outgoing(target.id)
      .flatMap((edge) =>
        edge.kind === 'references' && (edge.flowKind ?? 'primary') === 'primary'
          ? [edge.targetRef]
          : [],
      ),
  );
  const byRef = indexStorySteps(flow.steps);
  for (const receiver of flow.steps) {
    if (receiver.entityId !== target.id || !receiver.asOf) continue;
    for (const ref of receiver.basedOn) {
      const receipt = uniqueMatch(byRef.get(ref));
      if (!receipt?.asOf) continue;
      const proof = graph.getEntity(receipt.entityId);
      if (
        !isFulfillmentConfirmation(proof) ||
        proof.contextRef === target.contextRef ||
        !isContractContext(graph.getEntity(proof.contextRef)) ||
        !graph
          .outgoing(proof.id)
          .some(
            (edge) =>
              graph.classifyRelationshipSemantic(edge) === 'fulfillment',
          )
      )
        continue;
      const frame = receipt.callStack?.at(-1);
      const binding =
        frame &&
        bindings.get(canonicalStepRef(frame.parentStoryId, frame.slotStepId));
      const socket =
        frame &&
        binding?.providerStoryId === receipt.storyId &&
        binding.returnStepId === receipt.stepId &&
        accepted.has(frame.roleEntityRef) &&
        graph
          .outgoing(proof.id)
          .some(
            (edge) =>
              edge.kind === 'plays_role' &&
              (edge.flowKind ?? 'primary') === 'primary' &&
              edge.targetRef === frame.roleEntityRef,
          )
          ? frame.roleEntityRef
          : undefined;
      const direct = accepted.has(proof.id);
      if (socket || direct) yield { receiver, receipt, socket, direct };
    }
  }
}

function inversionChange(
  prior: StoryIndex,
  next: StoryIndex,
  base: FlowScenarioTrace,
  evolution: EvolutionReviewContext,
  inversion: Extract<
    AuthoringPlan['commands'][number]['command'],
    { op: 'invert_dependency' }
  >,
  variation?: { storyId: string; trace: FlowScenarioTrace },
) {
  const { graph } = next;
  const resolveEntity = (ref: string) =>
    graph.getEntity(ref) ?? graph.entities().find(({ key }) => key === ref);
  const target = resolveEntity(inversion.targetConfirmationRef);
  const provider = resolveEntity(inversion.providerConfirmationRef);
  const { baselineStepRef, comparisonStepRef } = evolution.selectedSteps ?? {};
  const baselineStep = baselineStepRef
    ? uniqueMatch(indexStorySteps(base.steps).get(baselineStepRef))
    : undefined;
  if (
    !isFulfillmentConfirmation(target) ||
    !isFulfillmentConfirmation(provider) ||
    target.contextRef === provider.contextRef ||
    !isContractContext(graph.getEntity(target.contextRef)) ||
    !isContractContext(graph.getEntity(provider.contextRef)) ||
    (baselineStepRef
      ? baselineStep?.entityId !== target.id || !baselineStep.asOf
      : !base.steps.some((step) => step.entityId === target.id && step.asOf))
  )
    return 'review.evolution_scope';

  const primary = (edge: DomainModelDocument['relationships'][number]) =>
    (edge.flowKind ?? 'primary') === 'primary';
  const accepts = (edge: DomainModelDocument['relationships'][number]) =>
    edge.kind === 'references' && primary(edge);
  const plays = (edge: DomainModelDocument['relationships'][number]) =>
    edge.kind === 'plays_role' && primary(edge);
  const direct = prior.graph
    .outgoing(target.id)
    .filter((edge) => accepts(edge) && edge.targetRef === provider.id);
  const { socket } = inversion;
  const requested =
    socket.mode === 'reuse' ? resolveEntity(socket.ref)?.id : undefined;
  const sockets = graph.outgoing(target.id).filter((edge) => {
    if (!accepts(edge)) return false;
    const role = graph.getEntity(edge.targetRef);
    if (
      role?.category !== 'role' ||
      role.kind !== 'evidence' ||
      role.contextRef !== target.contextRef ||
      (socket.mode === 'reuse' && role.id !== requested) ||
      (socket.mode === 'create' &&
        (prior.graph.getEntity(role.id) || role.label !== socket.label))
    )
      return false;
    return graph
      .incoming(role.id)
      .some((binding) => plays(binding) && binding.sourceRef === provider.id);
  });
  const [receiver] = sockets;
  if (sockets.length !== 1 || direct.length > 1 || !receiver)
    return 'review.evolution_dependency_required';
  const socketId = receiver.targetRef;
  const [removed] = direct;
  const retainedReceiver = prior.graph.getRelationship(receiver.id);
  const wasReceived =
    retainedReceiver !== undefined &&
    accepts(retainedReceiver) &&
    retainedReceiver.sourceRef === target.id &&
    retainedReceiver.targetRef === socketId;
  if (
    removed
      ? graph
          .outgoing(target.id)
          .some((edge) => accepts(edge) && edge.targetRef === provider.id) ||
        !equalJsonData(removed.sourceCardinality, receiver.sourceCardinality) ||
        !equalJsonData(removed.targetCardinality, receiver.targetCardinality) ||
        removed.breachRuleRef !== receiver.breachRuleRef ||
        removed.notes !== receiver.notes
      : !wasReceived || socket.mode !== 'reuse'
  )
    return 'review.evolution_dependency_required';

  let exampleProvider = provider.id;
  if (variation) {
    const providers = new Set<string>();
    for (const { receipt, socket } of usedConfirmations(
      next,
      variation.trace,
      target,
    ))
      if (socket === socketId && receipt.storyId === variation.storyId)
        providers.add(receipt.entityId);
    const proof = providers.values().next().value;
    if (!proof || providers.size !== 1)
      return 'review.evolution_dependency_required';
    exampleProvider = proof;
  } else if (!removed) {
    // Adding a provider without showing where its returned confirmation is used
    // changes the accepted evidence but does not model an actual second way of working.
    return 'review.evolution_example_required';
  }
  const comparison = evolution.comparisonFlowId
    ? prior.flows.find(({ flowId }) => flowId === evolution.comparisonFlowId)
    : undefined;
  let comparisonUsesDirect = false;
  if (comparison) {
    const selected = comparisonStepRef
      ? uniqueMatch(indexStorySteps(comparison.steps).get(comparisonStepRef))
      : undefined;
    if (comparisonStepRef && !selected) return 'review.evolution_scope';
    const providers = new Set<string>();
    for (const { receiver, receipt, direct } of usedConfirmations(
      prior,
      comparison,
      target,
    )) {
      if (selected && selected !== receiver && selected !== receipt) continue;
      providers.add(receipt.entityId);
      if (direct && receipt.entityId === provider.id)
        comparisonUsesDirect = true;
    }
    if (providers.size !== 1 || !providers.has(exampleProvider))
      return 'review.evolution_scope';
  } else if (comparisonStepRef || evolution.comparisonFlowId) {
    return 'review.evolution_scope';
  }

  const baseFlows = base.fragment
    ? coveringAuthoredJourneys(prior, base.flowId).flatMap((id) => {
        const flow = prior.flows.find(({ flowId }) => flowId === id);
        return flow ? [flow] : [];
      })
    : [base];
  let baselineUsesDirect = false;
  let baselineUsesSocket = false;
  for (const flow of baseFlows) {
    for (const { receiver, receipt, direct, socket } of usedConfirmations(
      prior,
      flow,
      target,
    )) {
      if (
        baselineStep &&
        (flow === base
          ? receiver !== baselineStep
          : receiver.storyId !== baselineStep.storyId ||
            receiver.stepId !== baselineStep.stepId)
      )
        continue;
      if (direct && receipt.entityId === provider.id) baselineUsesDirect = true;
      if (socket === socketId) baselineUsesSocket = true;
    }
  }
  if (
    removed
      ? !baselineUsesDirect && !(baselineUsesSocket && comparisonUsesDirect)
      : !baselineUsesSocket || exampleProvider !== provider.id
  )
    return 'review.evolution_dependency_required';

  const oldPlayers = new Set(
    prior.graph
      .incoming(socketId)
      .filter(plays)
      .map(({ id }) => id),
  );
  const additions = new Set<string>();
  if (!wasReceived) additions.add(receiver.id);
  let widenedSocket = false;
  let boundExample = false;
  const incoming = graph.incoming(socketId);
  for (const edge of incoming) {
    if (!plays(edge)) continue;
    if (edge.sourceRef === exampleProvider) boundExample = true;
    const approved =
      edge.sourceRef === provider.id || edge.sourceRef === exampleProvider;
    if (!approved && (!wasReceived || !oldPlayers.has(edge.id)))
      return 'review.evolution_scope';
    if (oldPlayers.has(edge.id)) continue;
    widenedSocket = true;
    additions.add(edge.id);
  }
  if (!boundExample) return 'review.evolution_dependency_required';
  if (
    widenedSocket &&
    incoming.some((edge) => accepts(edge) && edge.sourceRef !== target.id)
  )
    return 'review.evolution_scope';
  return {
    targetId: target.id,
    providerId: provider.id,
    socketId,
    removed,
    additions,
  };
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
    !equalJsonData(before.manifest, after.manifest) ||
    before.readme !== after.readme ||
    !equalJsonData(before.businessStories, after.businessStories) ||
    !equalJsonData(before.domainStories, after.domainStories) ||
    !equalJsonData(before.readStories, after.readStories) ||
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
  if (
    !base?.steps.length ||
    (base.fragment &&
      (!authorizedInversion ||
        !coveringAuthoredJourneys(prior, base.flowId).length))
  )
    return 'review.evolution_baseline_changed';
  const previousRules = new Set(before.rules.map(({ id }) => id));
  const nextFlows = new Map(next.flows.map((flow) => [flow.flowId, flow]));
  const baselineObjects = new Set<string>();
  for (const flow of prior.flows) {
    if (flow !== base && (!authorizedInversion || flow.source !== 'authored'))
      continue;
    const retained = nextFlows.get(flow.flowId);
    if (
      !retained ||
      flow.traceDigest !== retained.traceDigest ||
      flow.steps.some(
        (step, i) =>
          !equalJsonData(step.receiptFields, retained.steps[i]?.receiptFields),
      )
    )
      return 'review.evolution_baseline_changed';
    for (const { entityId } of flow.steps) baselineObjects.add(entityId);
  }
  for (const id of baselineObjects)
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

  const inversion = inversions[0];
  if (inversion && link && (!linkedJourney || !journey))
    return 'review.evolution_example_required';
  if (
    inversion &&
    linkedJourney &&
    journey &&
    (journey.kind === 'breach_branch' ||
      journey.exception ||
      (linkedJourney.rootStoryId !== evolution.baseStoryId &&
        (journey.steps.some(
          (step) =>
            step.storyId === evolution.baseStoryId ||
            step.callStack?.some(
              ({ parentStoryId }) => parentStoryId === evolution.baseStoryId,
            ),
        ) ||
          journey.fixtures.some(
            ({ storyId }) => storyId === evolution.baseStoryId,
          ))))
  )
    return 'review.evolution_scope';
  const change =
    inversion &&
    inversionChange(
      prior,
      next,
      base,
      evolution,
      inversion,
      link && linkedJourney && journey
        ? { storyId: link.storyId, trace: journey }
        : undefined,
    );
  if (typeof change === 'string') return change;
  const existingEntities = new Set(before.entities.map(({ id }) => id));
  const nextEdges = new Map(after.relationships.map((edge) => [edge.id, edge]));
  const oldEdges = new Set(before.relationships.map(({ id }) => id));
  for (const edge of before.relationships) {
    const retained = nextEdges.get(edge.id);
    if (equalJsonData(edge, retained)) continue;
    if (!retained && change?.removed?.id === edge.id) continue;
    return 'review.evolution_baseline_changed';
  }
  for (const edge of after.relationships) {
    if (oldEdges.has(edge.id) || change?.additions.has(edge.id)) continue;
    const role = next.graph.getEntity(edge.targetRef);
    if (
      edge.sourceRef === change?.socketId ||
      edge.targetRef === change?.socketId ||
      (edge.kind === 'plays_role' &&
        role?.category === 'role' &&
        (role.kind === 'evidence' ||
          (authorizedInversion && existingEntities.has(role.id))))
    )
      return 'review.evolution_scope';
    if (
      baselineObjects.has(edge.sourceRef) ||
      (existingEntities.has(edge.sourceRef) &&
        existingEntities.has(edge.targetRef))
    )
      return 'review.evolution_baseline_changed';
  }

  const { stories, entities, contexts, workObjects } = evolutionClosure(
    next,
    [variant, journey],
    existingEntities,
    [change?.targetId, change?.providerId, change?.socketId],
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

export const EVOLUTION_REVIEW_INSTRUCTIONS = `【比较与演进】先用经办人熟悉的说法回答选定变化点：两例各办成什么、谁负责、凭什么算办完，到底哪里不同、哪些没变。有 baselineStep、comparisonStep 时按各自步骤和字段说。completionCriteria 只列与该实例相关联的完成凭证和适用条件；不把出现凭证或存在条件说成已经完成。没有关联的凭证时，只说明目前不能据此确认完成，不罗列其他可能做法。findings 是当前范围内的差异，不用其他步骤的差异填补缺的一侧。dimensions 只是线索，任何发现都不是交易凭证或修改授权。
把 sampleFields 等样本与双方约定分开；换值不等于换条款，未标模拟也不证明实际发生。数值和时点仍按原件引用要求；未取得引用时先说差异性质，不把样本值伪作原件。已知的事实、双方约定和用户本轮明确说明的做法，不再问一遍。只有缺失事实会改变责任、金额、时限或完成判断时，才用业务话问一个最要紧的问题；不列猜测的做法或选项。
通常不报结构术语或操作菜单。「讨论差异」和「讨论这一步」都是只读提问，默认不要求工程细节。只有用户明确问结构、影响或选定修改时，才在业务结论之后解释涉及哪些已有规则、凭证、依赖或其他流程，以及各自会怎样。按依据选择最小改动：
- 只换输入、金额、时间或渠道值：保留合同、规则和角色，用独立故事的本地步骤与样本值；新数据不是新条款。
- 已有条件/业务分支：让第二例走实际成立的路线，分别讲清放行或拒收结果。需要演示被守卫拦下的尝试时，用 what_if；要保存拒收后的例子，只记录已定义的拒收动作或凭证，不让被拒的办理冒充成功，也不改原规则或借原例的历史分叉。
- 渠道：区分同一合同的接收方式和真正的签约前协商。在门店或快递收件地点变化，不等于有独立快递服务合同；确有询价报价协商且明确选择 pre_contract 时，才用签约前上下文。
- 职责不变而做法确实不同：先复用已有角色或稳定引用。选定 roleify_and_invert_dependency 只要求起草，不是审批。只有证据支持同一接收方认可另一方的实际确认，才按 review 指南用同一程序把它接到已引用的凭证角色，或在确切直连上抽取后接入；在新旅程绑定实际接收步骤，保留原有责任、完成依据及原例。新增完成依据须由宿主审批，不能把选项、草稿或演练当成批准。
- 能力或独立合同：本方的公式仍是规则，传话仍是工具。另有明确职责分工、外部结果或回调时，查 roles 指南核对对应接口；只有明确的当事方、独立义务与产出凭证才建独立合同。稳定的跨合同依赖可直接引用，不必抽成合同角色；只有确实要替换同一依赖才考虑角色槽。
- 账期：先分辨发生时点、归属周期、出账时点与费率。只是换周期样本就不用新合同或新计价规则；实际变化以有依据的账期条款表示。
- 装配：只有实际前置、替换或编排变化才按 eml/assembly 用 AssembleBusinessStory(title, root) 和 Use；可组合已有独立履约故事，不改原装配。
提问、比较或建议只读。明确新增第二例才保存：查 review 指南，用全新的 FulfillmentStory 和可单独回放的 Perform 步骤，模拟标记 provenance:"simulation"，不借原故事的步骤或历史值冒充新原件；用 Variation(原故事, 新故事, {}) 持久登记对照，需要时加 options.kind 或 options.assembly。原故事、原样本与已确认口径照旧。一次 apply，普通保存不另批；只有实际回执才能确认两例已保存或通过正式回放。`;
