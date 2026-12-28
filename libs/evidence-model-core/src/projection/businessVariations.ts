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
  /** Observed means present in an unmarked trace, not verified historical fact. */
  readonly basis: 'structural' | 'observed' | 'explicit' | 'simulated';
  readonly signal: string;
  readonly roleKind?: RoleEntityAST['kind'];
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
    entityId: fact.entityId,
    ...('stepId' in fact
      ? { stepId: fact.stepId }
      : { fixtureId: fact.fixtureId }),
  };
}

/** Prefer exact occurrences, then unique occurrences of the same modeled object.
 * The latter compares samples, not whether the steps have the same business intent.
 */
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
      fact.entityId,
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
  const object = (fact: T) => (consumed.has(fact) ? undefined : fact.entityId);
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

type RoleUse = {
  role: RoleEntityAST;
  ref: BusinessVariationReference;
  usage: 'provider' | 'reference' | 'output' | 'callback';
};

function* modeledRoleUses(
  graph: DomainGraph,
  flow: FlowScenarioTrace,
  step: FlowStepTrace,
): Generator<RoleUse> {
  const entity = graph.getEntity(step.entityId);
  if (!isEvidenceEntity(entity)) return;
  const ref = reference(flow, step);
  for (const edge of graph.outgoing(entity.id)) {
    const role = graph.getEntity(edge.targetRef);
    if (!isRoleEntity(role)) continue;
    const target = { ...ref, roleId: role.id, relationshipId: edge.id };
    if (
      edge.kind === 'plays_role' &&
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
    const context = graph.getEntity(entity.contextRef);
    if (isContractContext(context)) {
      for (const edge of graph.outgoing(context.id)) {
        const role = graph.getEntity(edge.targetRef);
        if (
          edge.kind !== 'plays_role' ||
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
  for (const id of entity.callbackRoleRefs ?? []) {
    const role = graph.getEntity(id);
    if (isRoleEntity(role) && role.kind === 'third_party')
      yield { role, ref: { ...ref, roleId: role.id }, usage: 'callback' };
  }
}

const roleUseKey = ({ role, usage, ref }: RoleUse) =>
  JSON.stringify([role.id, usage, ref.operation, ref.output]);

interface SelectedFlow {
  steps: readonly FlowStepTrace[];
  dependencies(step: FlowStepTrace): readonly FlowStepTrace[];
  requestAncestors(step: FlowStepTrace): readonly FlowStepTrace[];
  uses: ReadonlyMap<FlowStepTrace, readonly RoleUse[]>;
}

function selectedFlow(
  flow: FlowScenarioTrace,
  graph: DomainGraph,
): SelectedFlow {
  const steps = flow.steps.filter(({ entityId }) => graph.getEntity(entityId));
  const byRef = indexStorySteps(steps);
  return {
    steps,
    dependencies: (step) =>
      step.basedOn.flatMap((ref) => uniqueMatch(byRef.get(ref)) ?? []),
    requestAncestors: (step) => {
      const refs = collectStoryDependencyRefs(
        step.basedOn,
        (ref) => uniqueMatch(byRef.get(ref))?.basedOn,
      );
      const requests: FlowStepTrace[] = [];
      for (const ref of refs) {
        const parents = byRef.get(ref);
        if (parents && parents.length > 1) return [];
        const parent = parents?.[0];
        if (parent && isFulfillmentRequest(graph.getEntity(parent.entityId)))
          requests.push(parent);
      }
      return requests;
    },
    uses: new Map(
      steps.map((step) => [step, [...modeledRoleUses(graph, flow, step)]]),
    ),
  };
}

function indexRequestConfirmations(graph: DomainGraph) {
  const byRequest = new Map<string, ReadonlySet<string>>();
  return (requestId: string) => {
    let ids = byRequest.get(requestId);
    if (ids) return ids;
    const request = graph.getEntity(requestId);
    if (!isFulfillmentRequest(request)) return new Set<string>();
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
  // A binding to the triggered receipt is the same relative input on both
  // routes. Preserve all other IDs and binding properties exactly.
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

/** Only a selected, model-bound external receipt can ground an independent contract.
 * A different context or different cast in a rehearsal does not imply one.
 */
function externalObligations(
  graph: DomainGraph,
  flow: FlowScenarioTrace,
  selected: SelectedFlow,
  consumer: FlowStepTrace,
  confirms: (requestId: string) => ReadonlySet<string>,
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
    const receipt = graph.getEntity(confirmation.entityId);
    if (!isFulfillmentConfirmation(receipt)) continue;
    const request = uniqueMatch(
      selected
        .requestAncestors(confirmation)
        .filter(
          ({ entityId }) =>
            ownerContextOf(graph.getEntity(entityId)) === receipt.contextRef &&
            confirms(entityId).has(receipt.id),
        ),
    );
    if (!request) continue;
    const entity = graph.getEntity(request.entityId);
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
      ...reference(flow, request),
      contextId: entity.contextRef,
      contractId: contract.id,
      requestId: entity.id,
      roleId: provider.role.id,
      relationshipId: provider.ref.relationshipId,
      providerEntityId: confirmation.entityId,
    });
  }
  return obligations;
}

/** Compare two selected traces from the same StoryIndex snapshot. This reads their
 * occurrences and local graph relations; it does not project other stories, replay,
 * adjudicate assumptions/disputes, or promote a sample to business policy.
 */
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
  const { graph } = index;
  const left = selectedFlow(baseline, graph);
  const right = selectedFlow(comparison, graph);
  const confirms = indexRequestConfirmations(graph);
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
  const matched = [...pairOccurrences(left.steps, right.steps)];
  const matchingLeft = new Set(matched.map(([a]) => a));
  const matchingRight = new Set(matched.map(([, b]) => b));
  for (const [a, b] of matched) {
    compareValues(a, b);
    if (a.asOf !== b.asOf) sample(a, b, 'sample_clock_changed', 'asOf');
    for (const [position, roleA, roleB, nameA, nameB] of [
      [
        'actor',
        a.actorRef,
        b.actorRef,
        a.actorInstanceName,
        b.actorInstanceName,
      ],
      [
        'recipient',
        a.targetActorRef,
        b.targetActorRef,
        a.recipientInstanceName,
        b.recipientInstanceName,
      ],
    ] as const) {
      const first = roleA ? graph.getEntity(roleA) : undefined;
      const second = roleB ? graph.getEntity(roleB) : undefined;
      if (
        !isPartyRole(first) ||
        !isPartyRole(second) ||
        first.contextRef !== second.contextRef
      )
        continue;
      const sameRole = first.id === second.id;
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
        baseline: { ...reference(baseline, a), roleId: first.id },
        comparison: { ...reference(comparison, b), roleId: second.id },
      });
    }
    const before = externalObligations(graph, baseline, left, a, confirms);
    const after = externalObligations(graph, comparison, right, b, confirms);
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

  const rightUses = groupDefinedBy([...right.uses.values()].flat(), roleUseKey);
  const leftUses = groupDefinedBy([...left.uses.values()].flat(), roleUseKey);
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
      baseline: use.ref,
      comparison: other.ref,
    });
  }

  // Rules are model facts, not rehearsed values. A confirmation can own
  // decisions in its own context or supply another context's evidence socket.
  const rulesByContext = new Map<
    string,
    ReadonlyMap<string, readonly RuleAST[]>
  >();
  const rulesFor = (selected: SelectedFlow, step: FlowStepTrace) => {
    const contexts = new Set([ownerContextOf(graph.getEntity(step.entityId))]);
    for (const { usage, role } of selected.uses.get(step) ?? [])
      if (usage === 'provider' && role.kind === 'evidence')
        contexts.add(role.contextRef);
    return [...contexts].flatMap((context) => {
      if (!context) return [];
      let rules = rulesByContext.get(context);
      if (!rules) {
        rules = groupDefinedBy(
          graph.rulesInContext(context),
          ({ trigger, id }) =>
            graph.hasDuplicateRule(id) ? undefined : trigger?.subjectRef,
        );
        rulesByContext.set(context, rules);
      }
      return rules.get(step.entityId) ?? [];
    });
  };
  const receipts = (selected: SelectedFlow) =>
    groupDefinedBy(
      selected.steps.flatMap((step) => {
        if (!isFulfillmentConfirmation(graph.getEntity(step.entityId)))
          return [];
        const rules = rulesFor(selected, step);
        const decisions = groupDefinedBy(rules, (rule) =>
          rule.kind === 'completion' ? decisionRequestRef(rule) : undefined,
        );
        const requests = groupDefinedBy(
          selected
            .requestAncestors(step)
            .filter(({ entityId }) => confirms(entityId).has(step.entityId)),
          ({ entityId }) => entityId,
        );
        // The rule selects the request type. The trace must still identify one
        // occurrence of that type, even when the receipt decides other requests too.
        return [...requests].flatMap(([id, occurrences]) => {
          const request = uniqueMatch(occurrences);
          if (
            !request ||
            (decisions.size ? !decisions.has(id) : requests.size !== 1)
          )
            return [];
          const rule = uniqueMatch(
            decisions
              .get(id)
              ?.filter(
                ({ contextRef }) =>
                  contextRef === ownerContextOf(graph.getEntity(id)),
              ),
          );
          return [{ step, request, rule, guards: rules.filter(isGuard) }];
        });
      }),
      ({ request }) => request,
    );
  const leftReceipts = receipts(left);
  const rightReceipts = receipts(right);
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
    if (routeA && routeB && routeA.step.entityId !== routeB.step.entityId) {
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
                requestId: request.entityId,
                ruleId: rule.id,
              },
            });
        }
        const otherUses = new Set(
          other.uses.get(otherRoute.step)?.map(roleUseKey),
        );
        for (const roleUse of selected.uses.get(route.step) ?? []) {
          if (!otherUses.has(roleUseKey(roleUse)))
            add({
              kind: 'role',
              signal: `modeled_role_${roleUse.usage}_differs`,
              basis: 'structural',
              recommendation: 'retain',
              roleKind: roleUse.role.kind,
              [side]: roleUse.ref,
            });
        }
      }
    }
    if (!a?.rule || !b?.rule || a.step.entityId === b.step.entityId) continue;
    const baselineRef = {
      ...reference(baseline, a.step),
      requestId: request.entityId,
      ruleId: a.rule.id,
    };
    const comparisonRef = {
      ...reference(comparison, b.step),
      requestId: request.entityId,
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
    const first = graph.getEntity(a.step.entityId);
    const second = graph.getEntity(b.step.entityId);
    if (
      sampleBasis(baseline, comparison, a.step, b.step) !== 'observed' ||
      !isFulfillmentConfirmation(first) ||
      !isFulfillmentConfirmation(second) ||
      first.responsibleRoleRef !== second.responsibleRoleRef ||
      !isPartyRole(graph.getEntity(first.responsibleRoleRef ?? ''))
    )
      continue;
    // A receipt that requires the other receipt is not an independent
    // implementation. A common modeled socket already provides reuse.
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
    if (!alreadyBound && !requiresOther)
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
      counterpart?.entityId !== anchor.entityId ||
      decisionRequestRef(rule) !== anchor.entityId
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
        requestId: anchor.entityId,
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
