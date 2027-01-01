import type { RuleExecutionOutcome } from '@evidence/model-core';
import type { RuleAST, Story } from '@evidence/schema';
import type {
  ProblemCode,
  ProblemResponse,
  RuleRejectionContract,
} from '@evidence/delivery-contracts';
import type { DeliveryRoutePurpose } from '../delivery/routeAddressing.js';
import type { DeliveryWrite } from './aggregateRuntime.js';

export interface CapabilityInvocation {
  readonly roleRef: string;
  readonly roleKey: string;
  readonly operation: string;
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly asOf: string;
  readonly idempotencyKey?: string;
}
export type CapabilityCallResult =
  | { readonly ok: true; readonly outputs: Readonly<Record<string, unknown>> }
  | {
      readonly ok: false;
      readonly errorCode: string;
      readonly message?: string;
    };
export interface CapabilityProvider {
  invoke(invocation: CapabilityInvocation): CapabilityCallResult;
}
export type CapabilityRegistry = Readonly<Record<string, CapabilityProvider>>;
export interface CapabilityRef {
  readonly roleRef: string;
  readonly operation: string;
  readonly errorCode?: string;
  readonly retryable?: boolean;
}
export interface RuntimePorts {
  clock(): string;
  idGenerator(entityKey: string, sequence: number): string;
  readonly capabilities?: CapabilityProvider | CapabilityRegistry;
  readonly isSimulatedFact?: (instanceId: string) => boolean;
}
export type RequestLifecycleState = 'open' | 'completed' | 'breached';
export interface DomainFactSeed {
  readonly instanceId: string;
  readonly entityRef: string;
  readonly parentRefs: readonly string[];
  readonly values: Readonly<Record<string, unknown>>;
}

interface FactIdentity extends DomainFactSeed {
  readonly entityKey: string;
  readonly contextRef?: string;
}
export interface DomainFactInstance extends FactIdentity {
  readonly emittedAt?: never;
  readonly actingRoleRef?: never;
  readonly requestState?: never;
  readonly matchedRuleRefs?: never;
}
export interface EvidenceFactInstance extends FactIdentity {
  readonly creationRouteId?: string;
  readonly basedOn?: readonly string[];
  readonly uses?: Readonly<Record<string, string>>;
  readonly actingRoleRef?: string;
  readonly emittedAt: string;
  readonly requestState?: RequestLifecycleState;
  readonly matchedRuleRefs?: readonly string[];
}
export type FactInstance = DomainFactInstance | EvidenceFactInstance;
export type EvidenceFactSeed = Omit<
  EvidenceFactInstance,
  'entityKey' | 'contextRef' | 'basedOn' | 'uses'
>;

export interface DispatchCommand {
  readonly entityRef: string;
  readonly routeId?: string;
  readonly actingRoleRef?: string;
  readonly callerInputs: Readonly<Record<string, unknown>>;
  readonly parentInstanceIds: readonly string[];
  readonly basedOn?: readonly string[];
  readonly uses?: Readonly<Record<string, string>>;
  readonly asOf?: string;
  readonly injectedCapabilityResults?: Readonly<
    Record<string, CapabilityCallResult>
  >;
  readonly injectedInstanceId?: string;
  readonly expectedBreachRuleRef?: string;
}
export interface RequestTransition {
  requestInstanceId: string;
  previousState: RequestLifecycleState;
  nextState: RequestLifecycleState;
  provenance?: 'simulation';
  ruleRef?: string;
  matchedRuleRefs: readonly string[];
}
export interface DynamicAffordance {
  routeId: string;
  entityRef: string;
  purpose: DeliveryRoutePurpose;
  status: 'ready' | 'blocked';
  reason?: string;
}
type FulfillmentProblemCode = Extract<
  ProblemCode,
  | 'role.forbidden'
  | 'input.forbiddenField'
  | 'input.invalid'
  | RuleRejectionContract['code']
  | 'derivation.failed'
  | 'capability.missingProvider'
  | 'capability.rejected'
  | 'capability.contractViolation'
  | 'state.conflict'
>;

type DispatchFailure = ProblemResponse<FulfillmentProblemCode> & {
  ok: false;
  capabilityRef?: CapabilityRef;
  invalidField?: string;
  message: string;
  failedRuleRef?: string;
  ruleOutcomes: RuleExecutionOutcome[];
};

export type DispatchResult =
  | {
      ok: true;
      status: 201 | 202;
      instance: EvidenceFactInstance;
      affordances: DynamicAffordance[];
      ruleOutcomes: RuleExecutionOutcome[];
      transitionedRequests: RequestTransition[];
    }
  | DispatchFailure;
export interface DeliverySource {
  deliveryWrite(
    entityRef: string,
    address: readonly string[],
  ): DeliveryWrite | undefined;
}
export interface FulfillmentRuntime {
  seedDomainFact(
    seed: DomainFactSeed,
    options?: { refresh: true },
  ): DomainFactInstance;
  seedEvidenceFact(seed: EvidenceFactSeed): EvidenceFactInstance;
  dispatch(command: DispatchCommand, source?: DeliverySource): DispatchResult;
  advanceClock(asOf: string): RequestTransition[];
  clock(): string;
  get(instanceId: string): FactInstance | undefined;
  instances(entityRef?: string): readonly FactInstance[];
  ancestors(instanceId: string): readonly FactInstance[];
  descendants?(instanceId: string, entityRef: string): readonly FactInstance[];
  affordancesOf(
    instanceId: string,
    actingRoleRef?: string,
    asOf?: string,
  ): DynamicAffordance[];
  ruleInputs(
    instanceId: string,
    rule: RuleAST,
    asOf: string,
  ): import('@evidence/cel').ExampleRuleInputs;
  lastDecision(
    instanceId: string,
    ruleRef: string,
  ): RuleExecutionOutcome | undefined;
  fork(): FulfillmentRuntime;
  exportStoryDraft(title: string): Story;
}
