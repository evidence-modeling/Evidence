import {
  deriveValues,
  executeRule,
  resolveRuleBindings,
  type DomainGraph,
  type RuleExecutionOutcome,
} from '@evidence/model-core';
import {
  isFulfillmentRequest,
  ruleRejectionContract,
  type RuleAST,
} from '@evidence/schema';
import {
  fixedProblem,
  type FixedProblemCode,
  type ProblemResponse,
} from '@evidence/delivery-contracts';
import { capabilityRequirements } from '../delivery/capabilities.js';
import { invokeCapabilities } from './capabilities.js';
import { deliveryExecutionIssue } from './deliveryExecution.js';
import { assembleFulfillmentCommand } from './fulfillmentCommandInputs.js';
import { checkFulfillmentCommandEligibility } from './fulfillmentCommandEligibility.js';
import type { FulfillmentFactStore } from './fulfillmentFactStore.js';
import type { FulfillmentModelIndexes } from './fulfillmentModelIndexes.js';
import type { FulfillmentRequestTransitions } from './fulfillmentRequestTransitions.js';
import type {
  DeliverySource,
  DispatchCommand,
  DispatchResult,
  EvidenceFactInstance,
  FulfillmentRuntime,
  RuntimePorts,
} from './types.js';

type DispatchFailure = Extract<DispatchResult, { ok: false }>;
type FailureCode = DispatchFailure['code'];
export type RejectFixed = (
  code: Extract<FailureCode, FixedProblemCode>,
  message: string,
  failedRuleRef?: string,
) => DispatchFailure;

export function createFulfillmentCommandProcessor(
  graph: DomainGraph,
  model: Pick<
    FulfillmentModelIndexes,
    | 'routesById'
    | 'routesByEntity'
    | 'hasChannelSigning'
    | 'allowed'
    | 'fields'
    | 'ownersByEntity'
    | 'receiptsByEntity'
    | 'rulesBySubject'
  >,
  facts: Pick<
    FulfillmentFactStore,
    | 'get'
    | 'has'
    | 'lineage'
    | 'emittedCount'
    | 'isAvailableId'
    | 'nearestOfType'
    | 'alreadyEmitted'
    | 'add'
  >,
  transitions: Pick<
    FulfillmentRequestTransitions,
    'lastDecision' | 'remedyProblem' | 'decisions' | 'transition'
  >,
  ports: RuntimePorts,
  affordancesOf: FulfillmentRuntime['affordancesOf'],
) {
  return function run(
    command: DispatchCommand,
    asOf: string,
    source?: DeliverySource,
  ): DispatchResult {
    const { entityRef, actingRoleRef } = command;
    const outcomes: RuleExecutionOutcome[] = [];
    const fail = (
      problem: ProblemResponse<FailureCode>,
      message: string,
      failedRuleRef?: string,
    ): DispatchFailure => ({
      ok: false,
      ...problem,
      message,
      failedRuleRef,
      ruleOutcomes: outcomes,
    });
    const failFixed: RejectFixed = (code, message, failedRuleRef) =>
      fail(fixedProblem(code), message, failedRuleRef);
    const assembled = assembleFulfillmentCommand(
      graph,
      model,
      facts,
      ports,
      command,
      asOf,
      failFixed,
    );
    if (!assembled.ok) return assembled;
    const { entity, routeId, attributes, parents, ancestors, id, values } =
      assembled;
    const eligible = checkFulfillmentCommandEligibility(
      graph,
      model,
      facts,
      transitions,
      command,
      assembled,
      asOf,
      outcomes,
      failFixed,
    );
    if (!eligible.ok) return eligible;
    const { owners } = eligible;
    const checkDelivery = () =>
      entity.delivery &&
      deliveryExecutionIssue(
        graph,
        facts,
        entity.delivery,
        command,
        asOf,
        owners,
        source,
      );
    const deliveryFailure = checkDelivery();
    if (deliveryFailure) return failFixed('input.invalid', deliveryFailure);
    const capabilities = capabilityRequirements(graph, attributes);
    const capabilityFailure = invokeCapabilities(
      capabilities,
      ports,
      command,
      values,
      ancestors,
      asOf,
    );
    if (capabilityFailure) return capabilityFailure;
    // A synchronous capability may have dispatched another command in this session.
    if (facts.has(id))
      return failFixed('state.conflict', `Unavailable instance ID '${id}'.`);
    if (entity.delivery && capabilities.length) {
      if (
        owners.some(
          (owner) => facts.get(owner.instanceId)?.requestState !== 'open',
        )
      )
        return failFixed(
          'state.conflict',
          'Delivery request is already closed.',
        );
      const changed = checkDelivery();
      if (changed) return failFixed('input.invalid', changed);
    }
    const candidate: EvidenceFactInstance = {
      instanceId: id,
      entityRef,
      entityKey: entity.key,
      contextRef: entity.contextRef,
      actingRoleRef,
      emittedAt: asOf,
      ...(routeId !== undefined && { creationRouteId: routeId }),
      parentRefs: parents,
      basedOn: command.basedOn ? [...command.basedOn] : [],
      ...(command.uses && { uses: { ...command.uses } }),
      values,
      ...(isFulfillmentRequest(entity) && { requestState: 'open' }),
    };
    const ruleFacts = [
      ...facts.lineage(parents).filter((f) => f.entityRef !== entityRef),
      candidate,
    ];
    // Lineage visits each ancestor once. Keep repeated *explicit* selections
    // visible to rules so a collection cannot silently accept the same original.
    if (command.parentInstanceIds.length > 1) {
      const selected = new Set<string>();
      for (const parent of command.parentInstanceIds) {
        if (selected.has(parent)) {
          const source = ruleFacts.find(
            ({ instanceId }) => instanceId === parent,
          );
          if (source) ruleFacts.push(source);
        } else selected.add(parent);
      }
    }
    const triggered = model.rulesBySubject.get(entityRef) ?? [];
    const check = (rule: RuleAST) => {
      const outcome = executeRule(graph, rule, () =>
        resolveRuleBindings(graph, rule, ruleFacts, asOf),
      );
      outcomes.push(outcome);
      if (outcome.value === true) return undefined;
      return fail(
        ruleRejectionContract(rule.kind)!,
        outcome.error ?? rule.description,
        rule.id,
      );
    };
    for (const rule of triggered.filter(
      (r) => r.trigger!.event === 'before_emit',
    )) {
      const rejection = check(rule);
      if (rejection) return rejection;
    }
    const issue = deriveValues(graph, candidate, ruleFacts, values, outcomes);
    if (issue)
      return failFixed('derivation.failed', issue.error!, issue.ruleRef);
    for (const rule of triggered.filter(
      (r) => r.kind === 'invariant' && r.trigger!.event === 'on_emit',
    )) {
      const rejection = check(rule);
      if (rejection) return rejection;
    }
    const transitionedRequests = owners.flatMap((owner) =>
      transitions.decisions(
        owner,
        triggered.filter(
          (r) =>
            r.trigger!.event === 'on_emit' &&
            r.trigger!.requestRef === owner.entityRef,
        ),
        asOf,
        outcomes,
        candidate,
      ),
    );
    facts.add(candidate);
    transitions.transition(transitionedRequests);
    return {
      ok: true,
      status: entity.asyncAcceptance ? 202 : 201,
      instance: candidate,
      affordances: affordancesOf(id, actingRoleRef, asOf),
      ruleOutcomes: outcomes,
      transitionedRequests,
    };
  };
}
