import { isStoryEvidenceSlot } from '../queries/storyWorkObject.js';
import {
  canonicalStepRef,
  compareText,
  decisionRequestRef,
  equalJsonData,
  groupDefinedBy,
  isCapabilityRole,
  isContractContext,
  isContractEntity,
  isEvidenceEntity,
  isFulfillmentConfirmation,
  isFulfillmentRequest,
  isPartyRole,
  isRoleEntity,
  ownerContextOf,
  type RoleEntityAST,
  type RuleAST,
  type StoryProvenance,
} from '@evidence/schema';
import { fulfillmentEndpoints, type DomainGraph } from '../model/graph.js';
import type { StoryIndex } from '../story/flowStoryProjector.js';
import {
  collectStoryDependencyRefs,
  indexStorySteps,
  uniqueMatch,
} from '../trace/storyLocations.js';
import type {
  FlowFixtureTrace,
  FlowScenarioTrace,
  FlowStepTrace,
} from '../trace/types.js';
import { isAllowedPlaysRoleEndpoints } from '../validation/validateRelationship.js';

export type BusinessVariationReference = {
  readonly flowId: string;
  readonly storyId: string;
  readonly stepRef: string;
  readonly entityId: string;
  readonly attribute?: string;
  readonly ruleId?: string;
  readonly roleId?: string;
  readonly contextId?: string;
  readonly contractId?: string;
  readonly requestId?: string;
  readonly relationshipId?: string;
  readonly providerEntityId?: string;
  readonly operation?: string;
  readonly output?: string;
  readonly provenance?: StoryProvenance;
} & (
  | { readonly stepId: string; readonly fixtureId?: never }
  | { readonly fixtureId: string; readonly stepId?: never }
);

export interface BusinessVariationFinding {
  readonly kind: 'data' | 'condition' | 'obligation' | 'role' | 'contract';
  readonly recommendation:
    | 'retain'
    | 'reuse'
    | 'potential_abstraction'
    | 'separate_contract';
  readonly basis: 'structural' | 'observed' | 'explicit' | 'simulated';
  readonly signal: string;
  readonly roleKind?: RoleEntityAST['kind'];
  readonly roleUsage?: BusinessRoleUsage;
  readonly baseline?: BusinessVariationReference;
  readonly comparison?: BusinessVariationReference;
}

type Fact = FlowStepTrace | FlowFixtureTrace;

function reference(
  flow: FlowScenarioTrace,
  fact: Fact,
): BusinessVariationReference {
  return {
    flowId: flow.flowId,
    storyId: fact.storyId,
    stepRef: fact.ref,
    entityId: fact.objectRef,
    ...(fact.provenance && { provenance: fact.provenance }),
    ...('stepId' in fact
      ? { stepId: fact.stepId }
      : { fixtureId: fact.fixtureId }),
  };
}

function* pairOccurrences<T extends Fact>(
  left: readonly T[],
  right: readonly T[],
) {
  const consumed = new Set<T>();
  const occurrenceKey = (fact: T) =>
    JSON.stringify([
      canonicalStepRef(
        fact.storyId,
        'stepId' in fact ? fact.stepId : fact.fixtureId,
      ),
      fact.ref,
      fact.objectRef,
    ]);
  const exact = groupDefinedBy(right, occurrenceKey);
  const exactLeft = groupDefinedBy(left, occurrenceKey);
  for (const [key, candidates] of exactLeft) {
    const a = uniqueMatch(candidates);
    const b = uniqueMatch(exact.get(key));
    if (!a || !b) continue;
    consumed.add(a);
    consumed.add(b);
    yield [a, b] as const;
  }
  const object = (fact: T) => (consumed.has(fact) ? undefined : fact.objectRef);
  const byObject = groupDefinedBy(right, object);
  for (const [key, candidates] of groupDefinedBy(left, object)) {
    const a = uniqueMatch(candidates);
    const b = uniqueMatch(byObject.get(key));
    if (a && b) yield [a, b] as const;
  }
}

function sampleBasis(
  left: FlowScenarioTrace,
  right: FlowScenarioTrace,
  a: Fact,
  b: Fact,
) {
  if (a.provenance === 'simulation' || b.provenance === 'simulation')
    return 'simulated';
  return left.source === 'structural' || right.source === 'structural'
    ? 'structural'
    : 'observed';
}

const primaryReference = (edge: { kind: string; flowKind?: string }) =>
  edge.kind === 'references' && (edge.flowKind ?? 'primary') === 'primary';

type BusinessRoleUsage =
  | 'actor'
  | 'recipient'
  | 'responsible'
  | 'contract_party'
  | 'work_object'
  | 'provider'
  | 'reference'
  | 'output'
  | 'callback';

type RoleUse = {
  role: RoleEntityAST;
  ref: BusinessVariationReference;
  usage: BusinessRoleUsage;
};

export interface BusinessRoleSignal {
  readonly id: string;
  readonly label: string;
  readonly kind: RoleEntityAST['kind'];
  readonly usage: BusinessRoleUsage;
  readonly ref: BusinessVariationReference;
  readonly fulfillment?: {
    readonly request: BusinessVariationReference;
    readonly completionRuleId?: string;
  };
}

function* modeledRoleUses(
  graph: DomainGraph,
  flow: FlowScenarioTrace,
  step: FlowStepTrace,
): Generator<RoleUse> {
  const entity = graph.getEntity(step.objectRef);
  const ref = reference(flow, step);
  for (const [usage, id] of [
    ['actor', step.actorRef],
    ['recipient', step.targetActorRef],
  ] as const) {
    const role = id ? graph.getEntity(id) : undefined;
    if (isRoleEntity(role))
      yield { role, ref: { ...ref, roleId: role.id }, usage };
  }
  if (isStoryEvidenceSlot(entity))
    yield {
      role: entity,
      ref: { ...ref, roleId: entity.id },
      usage: 'work_object',
    };
  if (!isEvidenceEntity(entity)) return;
  const responsible = entity.responsibleRoleRef
    ? graph.getEntity(entity.responsibleRoleRef)
    : undefined;
  if (isPartyRole(responsible) && responsible.contextRef === entity.contextRef)
    yield {
      role: responsible,
      ref: { ...ref, roleId: responsible.id },
      usage: 'responsible',
    };
  for (const edge of graph.outgoing(entity.id)) {
    const role = graph.getEntity(edge.targetRef);
    if (!isRoleEntity(role)) continue;
    const target = { ...ref, roleId: role.id, relationshipId: edge.id };
    if (
      edge.kind === 'plays_role' &&
      (edge.flowKind ?? 'primary') === 'primary' &&
      isAllowedPlaysRoleEndpoints(entity, role)
    ) {
      yield {
        role,
        ref: { ...target, providerEntityId: entity.id },
        usage: 'provider',
      };
    } else if (
      primaryReference(edge) &&
      role.kind !== 'party' &&
      role.contextRef === entity.contextRef
    ) {
      yield { role, ref: target, usage: 'reference' };
    }
  }
  if (isContractEntity(entity)) {
    for (const id of entity.roleRefs ?? []) {
      const role = graph.getEntity(id);
      if (isPartyRole(role) && role.contextRef === entity.contextRef)
        yield { role, ref: { ...ref, roleId: id }, usage: 'contract_party' };
    }
    const context = graph.getEntity(entity.contextRef);
    if (isContractContext(context)) {
      for (const edge of graph.outgoing(context.id)) {
        const role = graph.getEntity(edge.targetRef);
        if (
          edge.kind !== 'plays_role' ||
          (edge.flowKind ?? 'primary') !== 'primary' ||
          !isRoleEntity(role) ||
          role.kind !== 'context' ||
          !isAllowedPlaysRoleEndpoints(context, role)
        )
          continue;
        yield {
          role,
          ref: {
            ...ref,
            contextId: context.id,
            roleId: role.id,
            relationshipId: edge.id,
            providerEntityId: context.id,
          },
          usage: 'provider',
        };
      }
    }
  }
  for (const { name, source } of entity.attributes ?? []) {
    if (source?.kind !== 'capability-output') continue;
    const role = graph.getEntity(source.roleRef);
    if (
      isCapabilityRole(role) &&
      role.contextRef === entity.contextRef &&
      role.capabilities?.some(
        ({ name, outputs }) =>
          name === source.operation &&
          outputs.some(({ name }) => name === source.output),
      )
    ) {
      yield {
        role,
        ref: {
          ...ref,
          roleId: role.id,
          attribute: name,
          operation: source.operation,
          output: source.output,
        },
        usage: 'output',
      };
    }
  }
  if (isFulfillmentConfirmation(entity)) {
    for (const id of entity.callbackRoleRefs ?? []) {
      const role = graph.getEntity(id);
      if (
        isRoleEntity(role) &&
        role.kind === 'third_party' &&
        role.contextRef === entity.contextRef
      )
        yield { role, ref: { ...ref, roleId: role.id }, usage: 'callback' };
    }
  }
}

const roleUseKey = ({ role, usage, ref }: RoleUse) =>
  JSON.stringify([role.id, usage, ref.operation, ref.output]);

const isRoleBinding = ({ usage }: RoleUse) =>
  usage === 'provider' ||
  usage === 'reference' ||
  usage === 'output' ||
  usage === 'callback';

interface CompletionRoute {
  step: FlowStepTrace;
  request: FlowStepTrace;
  rule?: RuleAST;
  guards: readonly RuleAST[];
}

interface SelectedFlow {
  flow: FlowScenarioTrace;
  steps: readonly FlowStepTrace[];
  stepsByRef: ReadonlyMap<string, readonly FlowStepTrace[]>;
  dependencies(step: FlowStepTrace): readonly FlowStepTrace[];
  ancestorRefs(step: FlowStepTrace): ReadonlySet<string>;
  uses: ReadonlyMap<FlowStepTrace, readonly RoleUse[]>;
  requestAncestors: ReadonlyMap<FlowStepTrace, readonly FlowStepTrace[]>;
  receipts: ReadonlyMap<FlowStepTrace, readonly CompletionRoute[]>;
}

type ConfirmationsOf = (requestId: string) => ReadonlySet<string>;
type ReceiptRules = (
  receiptId: string,
  contextId: string | undefined,
  uses: readonly RoleUse[],
) => readonly RuleAST[];

function selectedFlow(
  flow: FlowScenarioTrace,
  graph: DomainGraph,
  confirms: ConfirmationsOf,
  rulesFor: ReceiptRules,
): SelectedFlow {
  const steps = flow.steps.filter(({ objectRef }) =>
    graph.getEntity(objectRef),
  );
  const byRef = indexStorySteps(steps);
  const ancestors = new Map<FlowStepTrace, ReadonlySet<string>>();
  const ancestorRefs = (step: FlowStepTrace) => {
    let refs = ancestors.get(step);
    if (!refs) {
      refs = collectStoryDependencyRefs(
        step.basedOn,
        (ref) => uniqueMatch(byRef.get(ref))?.basedOn,
      );
      ancestors.set(step, refs);
    }
    return refs;
  };
  const uses = new Map<FlowStepTrace, readonly RoleUse[]>();
  const requestAncestors = new Map<FlowStepTrace, readonly FlowStepTrace[]>();
  const receipts = new Map<FlowStepTrace, readonly CompletionRoute[]>();
  for (const step of steps) {
    const stepUses = [...modeledRoleUses(graph, flow, step)];
    if (stepUses.length) uses.set(step, stepUses);
    const receipt = graph.getEntity(step.objectRef);
    if (!isFulfillmentConfirmation(receipt)) continue;
    const requests: FlowStepTrace[] = [];
    for (const ref of ancestorRefs(step)) {
      const candidates = byRef.get(ref);
      if (candidates && candidates.length > 1) {
        requests.length = 0;
        break;
      }
      const parent = candidates?.[0];
      if (parent && confirms(parent.objectRef).has(step.objectRef))
        requests.push(parent);
    }
    if (!requests.length) continue;
    requestAncestors.set(step, requests);
    const rules = rulesFor(receipt.id, receipt.contextRef, stepUses);
    const decisions = groupDefinedBy(rules, (rule) =>
      rule.kind === 'completion' ? decisionRequestRef(rule) : undefined,
    );
    const byRequest = groupDefinedBy(requests, ({ objectRef }) => objectRef);
    const guards = rules.filter(isGuard);
    const routes: CompletionRoute[] = [];
    for (const [id, occurrences] of byRequest) {
      const request = uniqueMatch(occurrences);
      if (
        !request ||
        (decisions.size ? !decisions.has(id) : byRequest.size !== 1)
      )
        continue;
      const requestContext = ownerContextOf(graph.getEntity(id));
      const rule = uniqueMatch(
        decisions
          .get(id)
          ?.filter(({ contextRef }) => contextRef === requestContext),
      );
      routes.push({ step, request, rule, guards });
    }
    if (routes.length) receipts.set(step, routes);
  }
  return {
    flow,
    steps,
    stepsByRef: byRef,
    dependencies: (step) =>
      step.basedOn.flatMap((ref) => uniqueMatch(byRef.get(ref)) ?? []),
    ancestorRefs,
    uses,
    requestAncestors,
    receipts,
  };
}

function indexRequestConfirmations(graph: DomainGraph): ConfirmationsOf {
  const byRequest = new Map<string, ReadonlySet<string>>();
  const empty: ReadonlySet<string> = new Set();
  return (requestId: string) => {
    let ids = byRequest.get(requestId);
    if (ids) return ids;
    const request = graph.getEntity(requestId);
    if (!isFulfillmentRequest(request)) return empty;
    const { confirmations, confirmationRoles } = fulfillmentEndpoints(
      graph,
      request,
    );
    ids = new Set([
      ...confirmations.map(({ id }) => id),
      ...confirmationRoles.flatMap(({ id }) =>
        graph.confirmationProvidersOf(id).map(({ id }) => id),
      ),
    ]);
    byRequest.set(requestId, ids);
    return ids;
  };
}

function sameGuard(a: RuleAST, b: RuleAST) {
  if (
    a.kind !== b.kind ||
    a.trigger?.event !== b.trigger?.event ||
    a.expression.trim() !== b.expression.trim()
  )
    return false;
  const normalize = ({ bindings, trigger }: RuleAST) =>
    Object.fromEntries(
      Object.entries(bindings).map(([name, binding]) => [
        name,
        'ref' in binding && binding.ref === trigger?.subjectRef
          ? { ...binding, ref: null }
          : binding,
      ]),
    );
  return equalJsonData(normalize(a), normalize(b));
}

const isGuard = (rule: RuleAST) =>
  rule.kind === 'precondition' ||
  rule.kind === 'eligibility' ||
  rule.kind === 'invariant';

function indexReceiptRules(graph: DomainGraph): ReceiptRules {
  const rulesByContext = new Map<
    string,
    ReadonlyMap<string, readonly RuleAST[]>
  >();
  return (receiptId, contextId, uses) => {
    const contexts = new Set(contextId ? [contextId] : []);
    for (const { usage, role } of uses)
      if (usage === 'provider' && role.kind === 'evidence')
        contexts.add(role.contextRef);
    return [...contexts].flatMap((context) => {
      let rules = rulesByContext.get(context);
      if (!rules) {
        rules = groupDefinedBy(
          graph.rulesInContext(context),
          ({ trigger, id }) =>
            graph.hasDuplicateRule(id) ? undefined : trigger?.subjectRef,
        );
        rulesByContext.set(context, rules);
      }
      return rules.get(receiptId) ?? [];
    });
  };
}

function externalObligations(
  graph: DomainGraph,
  selected: SelectedFlow,
  consumer: FlowStepTrace,
) {
  const obligations = new Map<string, BusinessVariationReference>();
  const required = selected.uses
    .get(consumer)
    ?.filter(
      ({ role, usage }) => role.kind === 'evidence' && usage === 'reference',
    );
  if (!required?.length) return obligations;
  for (const confirmation of selected.dependencies(consumer)) {
    const provider = uniqueMatch(
      selected.uses
        .get(confirmation)
        ?.filter(
          ({ role, usage }) =>
            usage === 'provider' &&
            required.some((use) => use.role.id === role.id),
        ),
    );
    if (!provider) continue;
    const receipt = graph.getEntity(confirmation.objectRef);
    if (!isFulfillmentConfirmation(receipt)) continue;
    const request = uniqueMatch(
      selected.requestAncestors
        .get(confirmation)
        ?.filter(
          ({ objectRef }) =>
            ownerContextOf(graph.getEntity(objectRef)) === receipt.contextRef,
        ),
    );
    if (!request) continue;
    const entity = graph.getEntity(request.objectRef);
    if (
      !isFulfillmentRequest(entity) ||
      !isContractContext(graph.getEntity(entity.contextRef))
    )
      continue;
    const contract = graph.rootContractOf(entity.contextRef);
    const parties = contract?.roleRefs;
    if (
      !contract ||
      contract.contextRef !== entity.contextRef ||
      !parties ||
      parties.length !== 2 ||
      parties[0] === parties[1] ||
      !entity.responsibleRoleRef ||
      !parties.includes(entity.responsibleRoleRef) ||
      !receipt.responsibleRoleRef ||
      receipt.responsibleRoleRef === entity.responsibleRoleRef ||
      !parties.includes(receipt.responsibleRoleRef) ||
      !parties.every((id) => {
        const role = graph.getEntity(id);
        return isPartyRole(role) && role.contextRef === entity.contextRef;
      })
    )
      continue;
    obligations.set(entity.id, {
      ...reference(selected.flow, request),
      contextId: entity.contextRef,
      contractId: contract.id,
      requestId: entity.id,
      roleId: provider.role.id,
      relationshipId: provider.ref.relationshipId,
      providerEntityId: confirmation.objectRef,
    });
  }
  return obligations;
}

export function classifyBusinessVariations({
  baseline,
  comparison,
  index,
}: {
  baseline: FlowScenarioTrace;
  comparison: FlowScenarioTrace;
  index: StoryIndex;
}): readonly BusinessVariationFinding[] {
  if (baseline.flowId === comparison.flowId) return [];
  return selectedComparison(baseline, comparison, index.graph).findings;
}

function selectedComparison(
  baseline: FlowScenarioTrace,
  comparison: FlowScenarioTrace | undefined,
  graph: DomainGraph,
  focus?: BusinessVariationFocus,
) {
  const confirms = indexRequestConfirmations(graph);
  const rulesFor = indexReceiptRules(graph);
  const left = selectedFlow(baseline, graph, confirms, rulesFor);
  const right =
    comparison && selectedFlow(comparison, graph, confirms, rulesFor);
  const baselineStep = focus?.baselineStepRef
    ? uniqueMatch(left.stepsByRef.get(focus.baselineStepRef))
    : undefined;
  const comparisonStep = focus?.comparisonStepRef
    ? uniqueMatch(right?.stepsByRef.get(focus.comparisonStepRef))
    : undefined;
  const pair =
    baselineStep &&
    comparisonStep &&
    baselineStep.objectRef === comparisonStep.objectRef
      ? ([baselineStep, comparisonStep] as const)
      : undefined;
  const findings =
    right && baseline.flowId !== right.flow.flowId
      ? compareSelectedFlows(graph, left, right, pair)
      : [];
  return { left, right, findings, baselineStep, comparisonStep };
}

export interface BusinessVariationFocus {
  readonly baselineStepRef?: string;
  readonly comparisonStepRef?: string;
}

export interface SelectedFulfillmentRoute {
  readonly request: BusinessVariationReference;
  readonly receipt: BusinessVariationReference;
  readonly completionRuleId?: string;
}

export interface BusinessVariationAnalysis {
  readonly findings: readonly BusinessVariationFinding[];
  readonly baselineRoles: readonly BusinessRoleSignal[];
  readonly comparisonRoles?: readonly BusinessRoleSignal[];
  readonly selectedFulfillment?: {
    readonly baseline?: readonly SelectedFulfillmentRoute[];
    readonly comparison?: readonly SelectedFulfillmentRoute[];
  };
}

const MAX_ROLE_SIGNALS = 8;

type RoleAnchor = {
  ref: BusinessVariationReference;
  usage?: BusinessRoleUsage;
};

function roleSignals(
  selected: SelectedFlow,
  other: SelectedFlow | undefined,
  anchors: readonly RoleAnchor[],
  focus: string | undefined,
): BusinessRoleSignal[] {
  const counterpartUses = new Set<string>();
  for (const uses of other?.uses.values() ?? [])
    for (const use of uses) counterpartUses.add(roleUseKey(use));
  const anchorRoles = groupDefinedBy(anchors, ({ ref }) => ref.stepRef);
  const candidates = new Map<
    string,
    { use: RoleUse; step: FlowStepTrace; rank: number }
  >();
  for (const [step, uses] of selected.uses) {
    const stepAnchors = anchorRoles.get(step.ref);
    const completes = selected.receipts.get(step)?.some(({ rule }) => rule);
    for (const use of uses) {
      const { usage } = use;
      const key = roleUseKey(use);
      const matchedRole = stepAnchors?.some(
        ({ ref: { roleId, relationshipId, attribute }, usage: anchorUsage }) =>
          roleId === use.role.id &&
          (!relationshipId || relationshipId === use.ref.relationshipId) &&
          (!attribute || attribute === use.ref.attribute) &&
          (anchorUsage ? anchorUsage === usage : isRoleBinding(use)),
      );
      const diff = !!other && !counterpartUses.has(key);
      const priority =
        step.ref === focus
          ? 4
          : matchedRole
            ? 3
            : stepAnchors
              ? 2
              : diff
                ? 1
                : 0;
      const supportingEvidence =
        usage === 'responsible' && completes
          ? 2
          : Number(isRoleBinding(use) || usage === 'responsible');
      const rank = 3 * priority + supportingEvidence;
      const existing = candidates.get(key);
      if (!existing || rank > existing.rank)
        candidates.set(key, { use, step, rank });
    }
  }
  const ranked = [...candidates.values()].sort((a, b) => b.rank - a.rank);
  const retained = new Set<(typeof ranked)[number]>();
  const kinds = new Set<RoleEntityAST['kind']>();
  for (const candidate of ranked) {
    const kind = candidate.use.role.kind;
    if (kinds.has(kind)) continue;
    kinds.add(kind);
    retained.add(candidate);
  }
  for (const candidate of ranked) {
    if (retained.size >= MAX_ROLE_SIGNALS) break;
    retained.add(candidate);
  }
  return ranked
    .filter((candidate) => retained.has(candidate))
    .map(({ use, step }) => {
      const { role, ref, usage } = use;
      const receipt = uniqueMatch(selected.receipts.get(step));
      return {
        id: role.id,
        kind: role.kind,
        label: role.label.slice(0, 160),
        usage,
        ref,
        ...(receipt && {
          fulfillment: {
            request: reference(selected.flow, receipt.request),
            ...(receipt.rule && { completionRuleId: receipt.rule.id }),
          },
        }),
      };
    });
}

function fulfillmentAt(
  selected: SelectedFlow,
  occurrence: FlowStepTrace,
): SelectedFulfillmentRoute[] {
  const decisions: SelectedFulfillmentRoute[] = [];
  const structural: SelectedFulfillmentRoute[] = [];
  const maxRoutes = 8;
  for (const [receipt, ancestors] of selected.requestAncestors) {
    const routes = selected.receipts.get(receipt);
    for (const request of ancestors) {
      if (request !== occurrence && receipt !== occurrence) continue;
      if (
        ancestors.some(
          (other) => other !== request && other.objectRef === request.objectRef,
        )
      )
        continue;
      const rule = routes?.find((route) => route.request === request)?.rule;
      const output = rule ? decisions : structural;
      if (output.length >= maxRoutes) continue;
      output.push({
        request: reference(selected.flow, request),
        receipt: reference(selected.flow, receipt),
        ...(rule && { completionRuleId: rule.id }),
      });
      if (decisions.length >= maxRoutes) return decisions;
    }
  }
  return decisions.concat(structural.slice(0, maxRoutes - decisions.length));
}

export function analyzeBusinessVariations({
  baseline,
  comparison,
  index,
  focus,
}: {
  baseline: FlowScenarioTrace;
  comparison?: FlowScenarioTrace;
  index: StoryIndex;
  focus?: BusinessVariationFocus;
}): BusinessVariationAnalysis {
  const { left, right, findings, baselineStep, comparisonStep } =
    selectedComparison(baseline, comparison, index.graph, focus);
  const baselineAnchors: RoleAnchor[] = [];
  const comparisonAnchors: RoleAnchor[] = [];
  for (const { kind, baseline, comparison, roleUsage } of findings) {
    if (kind === 'data') continue;
    if (baseline) baselineAnchors.push({ ref: baseline, usage: roleUsage });
    if (comparison)
      comparisonAnchors.push({ ref: comparison, usage: roleUsage });
  }
  return {
    findings,
    baselineRoles: roleSignals(left, right, baselineAnchors, baselineStep?.ref),
    ...(right && {
      comparisonRoles: roleSignals(
        right,
        left,
        comparisonAnchors,
        comparisonStep?.ref,
      ),
    }),
    ...((baselineStep || comparisonStep) && {
      selectedFulfillment: {
        ...(baselineStep && { baseline: fulfillmentAt(left, baselineStep) }),
        ...(comparisonStep &&
          right && {
            comparison: fulfillmentAt(right, comparisonStep),
          }),
      },
    }),
  };
}

function compareSelectedFlows(
  graph: DomainGraph,
  left: SelectedFlow,
  right: SelectedFlow,
  focused?: readonly [FlowStepTrace, FlowStepTrace],
): readonly BusinessVariationFinding[] {
  const baseline = left.flow;
  const comparison = right.flow;
  const findings = new Map<string, BusinessVariationFinding>();
  const add = (finding: BusinessVariationFinding) => {
    findings.set(JSON.stringify(finding), finding);
  };
  const sample = (a: Fact, b: Fact, signal: string, attribute: string) => {
    add({
      kind: 'data',
      signal,
      recommendation: 'retain',
      basis: sampleBasis(baseline, comparison, a, b),
      baseline: { ...reference(baseline, a), attribute },
      comparison: { ...reference(comparison, b), attribute },
    });
  };
  const compareValues = (a: Fact, b: Fact) => {
    const names = new Set([...Object.keys(a.values), ...Object.keys(b.values)]);
    for (const name of names) {
      if (!equalJsonData(a.values[name], b.values[name]))
        sample(a, b, 'sample_value_changed', name);
    }
  };
  const matched = focused ? [focused] : [];
  for (const pair of pairOccurrences(left.steps, right.steps))
    if (!focused || (pair[0] !== focused[0] && pair[1] !== focused[1]))
      matched.push(pair);
  const matchingLeft = new Set(matched.map(([a]) => a));
  const matchingRight = new Set(matched.map(([, b]) => b));
  for (const [a, b] of matched) {
    compareValues(a, b);
    if (a.asOf !== b.asOf) sample(a, b, 'sample_clock_changed', 'asOf');
    for (const [position, nameA, nameB] of [
      ['actor', a.actorInstanceName, b.actorInstanceName],
      ['recipient', a.recipientInstanceName, b.recipientInstanceName],
    ] as const) {
      const first = left.uses.get(a)?.find(({ usage }) => usage === position);
      const second = right.uses.get(b)?.find(({ usage }) => usage === position);
      if (
        !first ||
        !second ||
        !isPartyRole(first.role) ||
        !isPartyRole(second.role) ||
        first.role.contextRef !== second.role.contextRef
      )
        continue;
      const sameRole = first.role.id === second.role.id;
      if (sameRole && (!nameA || !nameB || nameA === nameB)) continue;
      const basis = sampleBasis(baseline, comparison, a, b);
      add({
        kind: 'role',
        signal: sameRole
          ? `party_${position}_cast_changed`
          : `party_${position}_role_changed`,
        recommendation: sameRole && basis === 'observed' ? 'reuse' : 'retain',
        basis,
        roleKind: 'party',
        roleUsage: position,
        baseline: first.ref,
        comparison: second.ref,
      });
    }
    const before = externalObligations(graph, left, a);
    const after = externalObligations(graph, right, b);
    for (const [side, selected, other] of [
      ['baseline', before, after],
      ['comparison', after, before],
    ] as const) {
      if (!selected.size) continue;
      const existingContracts = new Set(
        [...other.values()].map(({ contractId }) => contractId),
      );
      for (const [id, ref] of selected) {
        if (other.has(id)) continue;
        add({
          kind: 'obligation',
          basis: 'structural',
          recommendation: 'retain',
          signal: 'independent_modeled_obligation',
          [side]: ref,
        });
        if (!existingContracts.has(ref.contractId))
          add({
            kind: 'contract',
            basis: 'structural',
            recommendation: 'separate_contract',
            signal: 'modeled_external_contract_boundary',
            [side]: ref,
          });
      }
    }
  }
  for (const [a, b] of pairOccurrences(baseline.fixtures, comparison.fixtures))
    compareValues(a, b);

  const rightUses = groupDefinedBy([...right.uses.values()].flat(), (use) =>
    isRoleBinding(use) ? roleUseKey(use) : undefined,
  );
  const leftUses = groupDefinedBy([...left.uses.values()].flat(), (use) =>
    isRoleBinding(use) ? roleUseKey(use) : undefined,
  );
  for (const [key, uses] of leftUses) {
    const use = uniqueMatch(uses);
    const other = uniqueMatch(rightUses.get(key));
    if (!use || !other || use.ref.entityId === other.ref.entityId) continue;
    add({
      kind: 'role',
      basis: 'structural',
      recommendation: 'reuse',
      signal: `modeled_role_${use.usage}_reused`,
      roleKind: use.role.kind,
      roleUsage: use.usage,
      baseline: use.ref,
      comparison: other.ref,
    });
  }

  const leftReceipts = groupDefinedBy(
    [...left.receipts.values()].flat(),
    ({ request }) => request,
  );
  const rightReceipts = groupDefinedBy(
    [...right.receipts.values()].flat(),
    ({ request }) => request,
  );
  for (const [request, counterpart] of matched) {
    const before = leftReceipts.get(request);
    const after = rightReceipts.get(counterpart);
    if (!before || !after) continue;
    const a = uniqueMatch(before.filter(({ rule }) => rule));
    const b = uniqueMatch(after.filter(({ rule }) => rule));
    const routeA =
      a ?? uniqueMatch(before.filter(({ step }) => !matchingLeft.has(step)));
    const routeB =
      b ?? uniqueMatch(after.filter(({ step }) => !matchingRight.has(step)));
    if (routeA && routeB && routeA.step.objectRef !== routeB.step.objectRef) {
      for (const [side, flow, selected, other, route, otherRoute] of [
        ['baseline', baseline, left, right, routeA, routeB],
        ['comparison', comparison, right, left, routeB, routeA],
      ] as const) {
        for (const rule of route.guards) {
          if (!otherRoute.guards.some((guard) => sameGuard(rule, guard)))
            add({
              kind: 'condition',
              signal: 'modeled_guard_differs',
              basis: 'explicit',
              recommendation: 'retain',
              [side]: {
                ...reference(flow, route.step),
                requestId: request.objectRef,
                ruleId: rule.id,
              },
            });
        }
        const otherUses = new Set(
          other.uses.get(otherRoute.step)?.map(roleUseKey),
        );
        for (const roleUse of selected.uses.get(route.step) ?? []) {
          if (isRoleBinding(roleUse) && !otherUses.has(roleUseKey(roleUse)))
            add({
              kind: 'role',
              signal: `modeled_role_${roleUse.usage}_differs`,
              basis: 'structural',
              recommendation: 'retain',
              roleKind: roleUse.role.kind,
              roleUsage: roleUse.usage,
              [side]: roleUse.ref,
            });
        }
      }
    }
    if (!a?.rule || !b?.rule || a.step.objectRef === b.step.objectRef) continue;
    const baselineRef = {
      ...reference(baseline, a.step),
      requestId: request.objectRef,
      ruleId: a.rule.id,
    };
    const comparisonRef = {
      ...reference(comparison, b.step),
      requestId: request.objectRef,
      ruleId: b.rule.id,
    };
    add({
      kind: 'obligation',
      signal: 'modeled_completion_decisions_differ',
      basis: 'explicit',
      recommendation: 'retain',
      baseline: baselineRef,
      comparison: comparisonRef,
    });
    const first = graph.getEntity(a.step.objectRef);
    const second = graph.getEntity(b.step.objectRef);
    const responsibleA = left.uses
      .get(a.step)
      ?.find(({ usage }) => usage === 'responsible');
    const responsibleB = right.uses
      .get(b.step)
      ?.find(({ usage }) => usage === 'responsible');
    if (
      responsibleA &&
      responsibleB &&
      responsibleA.role.id !== responsibleB.role.id
    )
      add({
        kind: 'role',
        signal: 'party_responsibility_role_changed',
        basis: 'structural',
        recommendation: 'retain',
        roleKind: 'party',
        roleUsage: 'responsible',
        baseline: { ...baselineRef, roleId: responsibleA.role.id },
        comparison: { ...comparisonRef, roleId: responsibleB.role.id },
      });
    if (
      sampleBasis(baseline, comparison, a.step, b.step) !== 'observed' ||
      !isFulfillmentConfirmation(first) ||
      !isFulfillmentConfirmation(second) ||
      first.contextRef !== second.contextRef ||
      !responsibleA ||
      responsibleA.role.id !== responsibleB?.role.id
    )
      continue;
    const alreadyBound = left.uses
      .get(a.step)
      ?.some(
        (use) =>
          use.usage === 'provider' &&
          right.uses
            .get(b.step)
            ?.some(
              (other) =>
                other.usage === 'provider' && other.role.id === use.role.id,
            ),
      );
    const requiresOther = (
      [
        [a.rule, first.id, second.id],
        [b.rule, second.id, first.id],
      ] as const
    ).some(
      ([rule, from, to]) =>
        Object.values(rule.bindings).some(
          (binding) => 'ref' in binding && binding.ref === to,
        ) ||
        graph
          .outgoing(from)
          .some((edge) => primaryReference(edge) && edge.targetRef === to),
    );
    const dependenciesA = left.ancestorRefs(a.step);
    const dependenciesB = right.ancestorRefs(b.step);
    const selectedDependency =
      left.steps.some(
        ({ objectRef, ref }) =>
          objectRef === second.id && dependenciesA.has(ref),
      ) ||
      right.steps.some(
        ({ objectRef, ref }) =>
          objectRef === first.id && dependenciesB.has(ref),
      );
    if (!alreadyBound && !requiresOther && !selectedDependency)
      add({
        kind: 'role',
        signal: 'same_obligation_distinct_completion_providers',
        basis: 'explicit',
        recommendation: 'potential_abstraction',
        roleKind: 'evidence',
        baseline: baselineRef,
        comparison: comparisonRef,
      });
  }

  for (const [side, flow, selected, other] of [
    ['baseline', baseline, left, right],
    ['comparison', comparison, right, left],
  ] as const) {
    const fork = flow.forkedFrom;
    if (!fork?.triggerRuleRef || graph.hasDuplicateRule(fork.triggerRuleRef))
      continue;
    const rule = graph.getRule(fork.triggerRuleRef);
    if (rule?.kind !== 'completion' && rule?.kind !== 'breach') continue;
    const atAnchor = (step: FlowStepTrace) =>
      step.storyId === fork.storyId && step.stepId === fork.stepId;
    const anchor = uniqueMatch(selected.steps.filter(atAnchor));
    const counterpart = uniqueMatch(other.steps.filter(atAnchor));
    if (
      !anchor ||
      counterpart?.objectRef !== anchor.objectRef ||
      decisionRequestRef(rule) !== anchor.objectRef
    )
      continue;
    const otherFlow = side === 'baseline' ? comparison : baseline;
    if (
      fork.storyId === otherFlow.forkedFrom?.storyId &&
      fork.stepId === otherFlow.forkedFrom.stepId &&
      fork.triggerRuleRef === otherFlow.forkedFrom.triggerRuleRef
    )
      continue;
    add({
      kind: 'condition',
      signal: 'modeled_outcome_branch',
      basis: 'explicit',
      recommendation: 'retain',
      [side]: {
        ...reference(flow, anchor),
        ruleId: rule.id,
        requestId: anchor.objectRef,
      },
    });
  }

  return [...findings.entries()]
    .sort(
      ([a, af], [b, bf]) =>
        Number(af.kind === 'data') - Number(bf.kind === 'data') ||
        compareText(a, b),
    )
    .map(([, finding]) => finding);
}
