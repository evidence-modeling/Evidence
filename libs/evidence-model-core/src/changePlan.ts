import {
  equalJsonData,
  type Assumption,
  type AttributeAST,
  type DisputePlayback,
  type DomainJourneyAST,
  type DomainStoryAST,
  type EntityCreation,
  type RelationshipAST,
  type RuleAST,
} from '@evidence/schema';

export interface ModelVersion {
  revision: number;
  digest: string;
}

export interface SourcePosition {
  line: number;
  column: number;
}

export interface PlanDiagnostic extends SourcePosition {
  code: string;
  message: string;
  candidates?: string[];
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

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

/** A reference is an existing UUID or an earlier creation's business key.
 * Only a model session can bind the latter to a permanent UUID. */
export type ChangeCommand =
  | { op: 'create'; entity: EntityCreation }
  | {
      op: 'link';
      kind: RelationshipAST['kind'];
      sourceRef: string;
      targetRef: string;
    }
  | {
      op: 'represent';
      representativeRef: string;
      principalRef: string;
      roleRef: string;
    }
  | { op: 'rule'; rule: WithoutId<RuleAST> }
  | {
      op: 'change_rule';
      ref: string;
      expression: string;
      bindings: RuleAST['bindings'];
    }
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
  | { op: 'declare_fields'; ref: string; fields: AttributeAST[] }
  | {
      op: 'story';
      story: DomainStoryAST;
      positions: Record<string, SourcePosition>;
    }
  | { op: 'journey'; journey: DomainJourneyAST };

export interface ChangePlan {
  base: ModelVersion;
  reads: string[];
  writes: string[];
  commands: ChangeCommand[];
  sourceMap: SourcePosition[];
  requiredDecisions: RepresentationGrant[];
  affectedFlows: string[];
}

export const MAX_PLAN_OPERATIONS = 512;

export function hasGrant(
  scope: PlanScope,
  grant: RepresentationGrant,
): boolean {
  return (
    scope.grants?.some((confirmed) => equalJsonData(confirmed, grant)) ?? false
  );
}
