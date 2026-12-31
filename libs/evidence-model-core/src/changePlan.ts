import {
  equalJsonData,
  type Assumption,
  type BusinessStory,
  type Story,
  type DomainStory,
  type FulfillmentStory,
  type AttributeAST,
  type ParticipantAccess,
  type Delivery,
  type CapabilityOperationAST,
  type DisputePlayback,
  type DomainJourneyAST,
  type DomainStoryAST,
  type EntityCreation,
  type RelationshipAST,
  type RuleAST,
  type RuleCounterexample,
} from '@evidence/schema';
import { z } from 'zod';
import type { AdministrativeCommand } from './administrativeCommands.js';
import type { FlowCommand } from './flowCommands.js';
import type { GrowthCommand } from './growthCommands.js';
import type { GraphCommand } from './graphCommands.js';

export type { AdministrativeCommand, FlowCommand, GraphCommand, GrowthCommand };

export interface ModelVersion {
  revision: number;
  digest: string;
}

/** Diagnostic metadata only. Authority always comes from the executing host. */
export const CommandOriginSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('eml'),
    line: z.int().positive(),
    column: z.int().positive(),
  }),
  z.strictObject({ kind: z.literal('ui'), action: z.string().min(1) }),
  z.strictObject({
    kind: z.literal('operator'),
    name: z.string().min(1),
    inputPath: z.string().optional(),
  }),
  z.strictObject({ kind: z.literal('cli'), command: z.string().min(1) }),
]);
export type CommandOrigin = z.infer<typeof CommandOriginSchema>;

export type StoryInputField = Pick<AttributeAST, 'name'> &
  Partial<Pick<AttributeAST, 'label' | 'valueType' | 'timeRole'>>;

export interface PlanDiagnostic {
  /** Absent only when the plan envelope itself has no valid origin. */
  origin?: CommandOrigin;
  code: string;
  message: string;
  candidates?: string[];
  /** Private context for a required value on the rejected authored step. */
  storyInput?: {
    storyId: string;
    stepId: string;
    title: string;
    activity: string;
    simulation: boolean;
    field: StoryInputField;
  };
}

/** New objects are named in their enclosing business context. Existing ones
 * must be confirmed by stable ID, never by a potentially ambiguous label. */
export type ConfirmedIdentity = string | { label: string; context: string };
export interface RepresentationGrant {
  representative: ConfirmedIdentity;
  principal: ConfirmedIdentity;
  role: ConfirmedIdentity;
}

export interface PlanScope {
  contexts: 'all' | readonly string[];
  createContexts: boolean;
  grants?: readonly RepresentationGrant[];
}

/** Supplied by the session's caller, never serialized into a plan or inferred from origin. */
export interface PlanExecutionScope extends PlanScope {
  allowHostCommands?: boolean;
}

export type HostCommand =
  | GraphCommand
  | FlowCommand
  | AdministrativeCommand
  | GrowthCommand;
export type ChangeCommand = AuthoringCommand | HostCommand;

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

export type RuleAuthoringChange =
  | {
      expression: string;
      bindings: RuleAST['bindings'];
      counterexamples?: RuleCounterexample[];
    }
  | {
      expression?: never;
      bindings?: never;
      counterexamples: RuleCounterexample[];
    };

export const VariationKindSchema = z.enum([
  'pre_contract',
  'roleify_and_invert_dependency',
]);
export type VariationKind = z.infer<typeof VariationKindSchema>;

/** Initial capability declarations are part of creating a fresh role, not a
 * grant to modify an existing role's operation contract. */
export type AuthoringEntityCreation =
  | Exclude<EntityCreation, { category: 'role' }>
  | (Extract<EntityCreation, { category: 'role' }> & {
      capabilities?: Omit<CapabilityOperationAST, 'storyStateChanges'>[];
    });

export interface ReferenceOutcome {
  flowKind: 'automatic_expiry' | 'breach_compensation' | 'escalation';
  terminalRemedyKind?: RelationshipAST['terminalRemedyKind'];
  breachRule: string;
  notes: string;
}

/** A reference is an existing UUID or an earlier creation's business key.
 * Only a model session can bind the latter to a permanent UUID. */
export type AuthoringCommand =
  | {
      op: 'create';
      entity: AuthoringEntityCreation;
      /** A nested domain Thing references its parent instead of becoming a root. */
      parentRef?: string;
    }
  | {
      op: 'link';
      kind: RelationshipAST['kind'];
      sourceRef: string;
      targetRef: string;
      /** Resolve only against this Request, including rules created earlier in the plan. */
      outcome?: ReferenceOutcome;
    }
  | {
      op: 'represent';
      representativeRef: string;
      principalRef: string;
      roleRef: string;
    }
  | { op: 'rule'; rule: WithoutId<RuleAST> }
  | ({ op: 'change_rule'; ref: string } & RuleAuthoringChange)
  | {
      op: 'revoke_representation';
      representativeRef: string;
      principalRef: string;
      roleRef: string;
    }
  | {
      op: 'remove';
      kind: 'entity' | 'relationship' | 'rule' | 'story' | 'journey';
      ref: string;
    }
  | { op: 'assumption'; assumption: Omit<Assumption, 'id' | 'status'> }
  | { op: 'dispute'; dispute: Omit<DisputePlayback, 'id' | 'status'> }
  | { op: 'rename'; ref: string; label: string }
  | { op: 'change_access'; ref: string; access: ParticipantAccess[] | null }
  | { op: 'change_delivery'; ref: string; delivery: Delivery | null }
  | { op: 'declare_fields'; ref: string; fields: AttributeAST[] }
  | { op: 'story'; story: DomainStoryAST }
  | {
      op: 'author_sources';
      sources: (Story | BusinessStory | DomainStory | FulfillmentStory)[];
    }
  | { op: 'journey'; journey: DomainJourneyAST }
  | {
      op: 'spawn_variation';
      sourceStoryId: string;
      storyId: string;
      variationKind?: VariationKind;
      journeyId?: string;
    }
  | {
      op: 'invert_dependency';
      targetConfirmationRef: string;
      providerConfirmationRef: string;
      socket:
        | { mode: 'auto' }
        | { mode: 'reuse'; ref: string }
        | { mode: 'create'; label: string };
    };

export interface PlannedCommand<C extends ChangeCommand = ChangeCommand> {
  command: C;
  origin: CommandOrigin;
  /** Local step IDs for a single story; source IDs and sourceId#stepId for author_sources. */
  stepOrigins?: Record<string, CommandOrigin>;
}

export interface ChangePlan<C extends ChangeCommand = ChangeCommand> {
  base: ModelVersion;
  reads: string[];
  writes: string[];
  commands: PlannedCommand<C>[];
  requiredDecisions: RepresentationGrant[];
  affectedFlows: string[];
}

/** Compiler output cannot contain host-only operations, even with a forged origin. */
export type AuthoringPlan = ChangePlan<AuthoringCommand>;

export const MAX_PLAN_OPERATIONS = 512;

export function hasGrant(
  scope: PlanScope,
  grant: RepresentationGrant,
): boolean {
  return (
    scope.grants?.some((confirmed) => equalJsonData(confirmed, grant)) ?? false
  );
}
