import {
  equalJsonData,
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
  | { op: 'rename'; ref: string; label: string };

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
