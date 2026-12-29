import type { z } from 'zod';
import type {
  MergeEntitiesSchema,
  MergeRuleSchema,
  UpsertRelationshipsInputSchema,
} from './hostInputs/graph.js';
import type {
  AttributeAST,
  AttributeSource,
  CapabilityOperationAST,
  EntityAST,
  EvidenceEntityAST,
  ParticipantEntityAST,
  RelationshipAST,
  RuleAST,
} from '@evidence/schema';

type Clearable<T> = { [K in keyof T]?: T[K] | null };

type EntityPatch = Clearable<
  Pick<EntityAST, 'aliases' | 'notes'> &
    Pick<ParticipantEntityAST, 'access'> &
    Pick<
      EvidenceEntityAST,
      | 'stage'
      | 'responsibleRoleRef'
      | 'roleRefs'
      | 'delivery'
      | 'callbackRoleRefs'
      | 'asyncAcceptance'
      | 'fulfillmentAction'
      | 'entryPlacement'
      | 'subjectMatter'
    >
> & { contextRef?: string };

type AttributeDefinition = Omit<AttributeAST, 'derivedByRuleRef'>;
type ClearableAttributeField = 'immutable' | 'notes' | 'source' | 'timeRole';
type AttributePatch = Partial<
  Omit<AttributeDefinition, ClearableAttributeField>
> &
  Clearable<Pick<AttributeDefinition, ClearableAttributeField>>;

type RelationshipPatch = Partial<Pick<RelationshipAST, 'label' | 'flowKind'>> &
  Clearable<
    Pick<
      RelationshipAST,
      | 'sourceCardinality'
      | 'targetCardinality'
      | 'notes'
      | 'terminalRemedyKind'
      | 'breachRuleRef'
    >
  >;

type RulePatch = Partial<
  Pick<
    RuleAST,
    | 'label'
    | 'description'
    | 'expression'
    | 'bindings'
    | 'resultType'
    | 'trigger'
  >
> &
  Clearable<Pick<RuleAST, 'notes' | 'counterexamples'>>;

type FieldSourceDecision =
  | { kind: 'unknown' }
  | { kind: 'direct'; source: AttributeSource; createFromOutput?: boolean }
  | {
      kind: 'derived';
      rule: Pick<
        RuleAST,
        | 'id'
        | 'label'
        | 'description'
        | 'expression'
        | 'bindings'
        | 'resultType'
      >;
    }
  | { kind: 'expression'; expression: string };

/** Host-only graph edits. Entity references accept UUIDs or model-wide business keys. */
export type GraphCommand =
  // Upserts resolve references against the whole batch, not one item at a time.
  | ({ op: 'merge_entities' } & z.input<typeof MergeEntitiesSchema>)
  | ({ op: 'merge_relationships' } & z.output<
      typeof UpsertRelationshipsInputSchema
    >)
  | { op: 'merge_rule'; rule: z.input<typeof MergeRuleSchema>; index?: number }
  | { op: 'replace_context_roots'; contextRef: string; rootRefs: string[] }
  | { op: 'update_entity'; edits: { ref: string; patch: EntityPatch }[] }
  | {
      op: 'rename_entity_identity';
      ref: string;
      name?: string;
      label?: string;
      key?: string;
    }
  | { op: 'delete_entities'; refs: string[]; cascade?: boolean }
  | {
      op: 'add_attribute';
      ref: string;
      attribute: AttributeDefinition;
      index?: number;
    }
  | {
      op: 'update_attribute';
      ref: string;
      attribute: string;
      patch: AttributePatch;
    }
  | {
      op: 'delete_attribute';
      ref: string;
      attribute: string;
      cascade?: boolean;
    }
  | {
      op: 'define_role_capability';
      roleRef: string;
      operation: CapabilityOperationAST;
    }
  | {
      op: 'delete_role_capability';
      roleRef: string;
      operation: string;
      cascade?: boolean;
    }
  | {
      op: 'bind_field_source';
      ref: string;
      attribute: string;
      decision: FieldSourceDecision;
    }
  | { op: 'update_relationship'; ref: string; patch: RelationshipPatch }
  | { op: 'update_rule'; rule: RuleAST }
  | { op: 'patch_rule'; ref: string; patch: RulePatch }
  | { op: 'delete_rule'; ref: string; cascade?: boolean };
