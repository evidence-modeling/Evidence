import type { EntityPlacementCode } from './errors.js';
import {
  type DomainModelDocument,
  ownerContextOf,
  contractRoleCountMessage,
  EVIDENCE_KIND_DEFINITIONS,
  EvidenceEntitySchema,
  ParticipantAccessSchema,
  isPartyRole,
  isContextEntity,
  isCapabilityRole,
  isContractEntity,
  type ContextEntityAST,
  type EntityAST,
  type RoleEntityAST,
  type RelationshipAST,
} from '@evidence/schema';
import { z } from 'zod';
import {
  contractSourceIssue,
  validateAttributeSource,
} from './validateAttributeSource.js';
import { validateAttributes } from './validateAttribute.js';
import { accessConditionIssue } from '../model/participantAccess.js';
import { isDomainParticipant } from '../queries/domainParticipant.js';
import { checkEvidencePlacement } from './validateEvidence.js';
import {
  addIssue,
  entityOf,
  type IssueContext,
  type ModelIndex,
} from './modelIndex.js';

export const isAllowedRoleContext = (
  role: Pick<RoleEntityAST, 'kind'>,
  context: Pick<ContextEntityAST, 'kind'>,
): boolean =>
  context.kind === 'contract' ||
  context.kind === 'pre_contract' ||
  (context.kind === 'domain' && role.kind === 'party');

export interface EntityPlacementIssue {
  readonly code: EntityPlacementCode;
  /** Path relative to the entity, so document validation can retain exact locations. */
  readonly path: readonly (string | number)[];
  readonly message: string;
}

export type ReportPlacementIssue = (
  code: EntityPlacementCode,
  path: EntityPlacementIssue['path'],
  message: string,
) => void;

const FulfillmentMetadataSchema = z.object({
  fulfillmentAction: EvidenceEntitySchema.shape.fulfillmentAction,
  asyncAcceptance: EvidenceEntitySchema.shape.asyncAcceptance,
  callbackRoleRefs: EvidenceEntitySchema.shape.callbackRoleRefs,
  delivery: EvidenceEntitySchema.shape.delivery,
});

/** Check entity placement without parsing the document or mutating it. */
export function entityPlacementIssues(
  document: DomainModelDocument,
  entity: EntityAST,
): EntityPlacementIssue[] {
  if (entity.category !== 'context' && entity.contextRef === undefined)
    return [
      {
        code: 'entity.contextRef.missing',
        path: ['contextRef'],
        message: '业务对象必须声明所属上下文。',
      },
    ];
  if (isContractEntity(entity)) {
    const message = contractRoleCountMessage(entity.roleRefs);
    if (message)
      return [{ code: 'entity.roleRefs.count', path: ['roleRefs'], message }];
  }
  // A mutation preview has not passed the AST parser like document validation has.
  if (entity.category === 'evidence') {
    const { fulfillmentAction, asyncAcceptance, callbackRoleRefs, delivery } =
      entity;
    const parsed = FulfillmentMetadataSchema.safeParse({
      fulfillmentAction,
      asyncAcceptance,
      callbackRoleRefs,
      delivery,
    });
    if (!parsed.success)
      return parsed.error.issues.map(({ path, message }) => ({
        code: 'entity.shape',
        path: path.map((part) =>
          typeof part === 'symbol' ? String(part) : part,
        ),
        message,
      }));
  }

  if (entity.category === 'participant') {
    if ('roleRefs' in entity)
      return [
        {
          code: 'entity.shape',
          path: ['roleRefs'],
          message: 'Use participant.access, not roleRefs.',
        },
      ];
    const result = ParticipantAccessSchema.optional().safeParse(entity.access);
    if (!result.success)
      return [
        {
          code: 'entity.shape',
          path: ['access'],
          message: result.error.message,
        },
      ];
  }
  const entities = new Map(document.entities.map((item) => [item.id, item]));
  entities.set(entity.id, entity);
  return collectPlacementIssues(entity, entities, document.relationships);
}

function collectPlacementIssues(
  entity: EntityAST,
  entities: ReadonlyMap<string, EntityAST>,
  relationships: readonly RelationshipAST[],
): EntityPlacementIssue[] {
  const issues: EntityPlacementIssue[] = [];
  const report: ReportPlacementIssue = (code, path, message) =>
    issues.push({ code, path, message });
  if (entity.category === 'context') return issues;

  const owner = entities.get(entity.contextRef);
  const context = isContextEntity(owner) ? owner : undefined;
  if (owner === undefined) {
    report(
      'entity.contextRef.unresolved',
      ['contextRef'],
      `unknown contextRef '${entity.contextRef}'.`,
    );
  } else if (context === undefined) {
    report(
      'entity.contextRef.notContext',
      ['contextRef'],
      `contextRef '${entity.contextRef}' must reference a Context.`,
    );
  }

  switch (entity.category) {
    case 'role':
      if (context !== undefined && !isAllowedRoleContext(entity, context)) {
        report(
          'entity.roleContext.kind',
          ['contextRef'],
          `A ${entity.kind} Role cannot belong to a ${context.kind} Context.`,
        );
      }
      break;
    case 'participant': {
      const seen = new Set<string>();
      const unconditional = new Set<string>();
      const conditional = new Set<string>();
      const publicReads = new Set<string>();
      const restricted = new Set<string>();
      for (const [i, grant] of (entity.access ?? []).entries()) {
        const path = ['access', i];
        const { operation, scope } = grant;
        if (scope === 'public') {
          if (publicReads.has(operation) || restricted.has(operation))
            report(
              'entity.shape',
              path,
              'A public query cannot have overlapping access declarations.',
            );
          publicReads.add(operation);
          continue;
        }
        restricted.add(operation);
        if (publicReads.has(operation))
          report(
            'entity.shape',
            path,
            'A public query cannot have restricted access.',
          );
        const type =
          'entitlementTypeRef' in grant ? grant.entitlementTypeRef : undefined;
        for (const [position, ref] of grant.roleRefs.entries()) {
          const role = entities.get(ref);
          const pair = `${operation}:${ref}`;
          const key = `${pair}:${type ?? ''}`;
          const at = [...path, 'roleRefs', position];
          const guarded = 'condition' in grant && !!grant.condition;
          if (
            seen.has(key) ||
            (guarded ? unconditional : conditional).has(pair)
          )
            report(
              'entity.roleRefs.count',
              at,
              'Conflicting access for the same role and operation.',
            );
          (guarded ? conditional : unconditional).add(pair);
          seen.add(key);
          if (
            !isPartyRole(role) ||
            (operation !== 'read' &&
              operation !== 'list' &&
              role.contextRef !== entity.contextRef)
          )
            report(
              !role
                ? 'entity.roleRefs.unresolved'
                : ownerContextOf(role) !== entity.contextRef
                  ? 'entity.roleRefs.foreign'
                  : 'entity.roleRefs.notPartyRole',
              at,
              'Access requires a party role. Writers must belong to this domain.',
            );
        }
        const entitlement = type ? entities.get(type) : undefined;
        if (type && !isDomainParticipant(entitlement, entities))
          report(
            'entity.shape',
            [...path, 'entitlementTypeRef'],
            'Expected a domain entitlement resource, not evidence or a role.',
          );
        else if (grant.scope === 'authorized' && grant.condition) {
          const message = accessConditionIssue(
            entity,
            grant.condition,
            entitlement?.category === 'participant' ? entitlement : undefined,
          );
          if (message) report('entity.shape', [...path, 'condition'], message);
        }
      }
      if (context !== undefined && context.kind !== 'domain') {
        if (entity.kind === 'party') {
          report(
            'entity.participantParty.contextKind',
            ['contextRef'],
            'Participant Party must belong to a Domain Context.',
          );
        } else {
          report(
            'entity.evidenceContext.kind',
            ['contextRef'],
            'Participant Thing must belong to a Domain Context.',
          );
        }
      }
      break;
    }
    case 'evidence':
      if (entity.delivery && entity.kind !== 'fulfillment_confirmation')
        report(
          'entity.shape',
          ['delivery'],
          'Only a fulfillment confirmation can attest delivery.',
        );
      checkEvidencePlacement(entity, context, entities, relationships, report);
      break;
  }
  return issues;
}

const validateContextRoots = (
  entity: ContextEntityAST,
  position: number,
  index: ModelIndex,
  ctx: IssueContext,
): void => {
  const roots = entity.rootRefs;
  const path = ['entities', position, 'rootRefs'];
  if (!roots?.length) {
    if (entity.kind !== 'pre_contract')
      addIssue(
        ctx,
        'entity.contextRoots.required',
        path,
        '上下文必须声明根对象。',
        entity.id,
      );
    return;
  }

  if (entity.kind === 'contract') {
    const contractRoots = roots.filter((ref) =>
      isContractEntity(entityOf(index, ref)),
    );
    if (roots.length !== 1 || contractRoots.length !== 1) {
      addIssue(
        ctx,
        'entity.contextRoots.contractCount',
        path,
        'Contract Context must have exactly one root Contract.',
        entity.id,
      );
    }
  }

  for (const ref of roots) {
    const target = entityOf(index, ref);
    if (target === undefined) {
      addIssue(
        ctx,
        'relationship.endpoint.unresolved',
        path,
        `rootRefs contains unknown id '${ref}'.`,
        entity.id,
      );
    } else if (ownerContextOf(target) !== entity.id) {
      addIssue(
        ctx,
        'entity.contextRoots.foreign',
        path,
        `root '${ref}' must belong to this Context.`,
        entity.id,
      );
    }
  }
};

export const validateEntities = (
  document: DomainModelDocument,
  index: ModelIndex,
  ctx: IssueContext,
): void => {
  const entities = new Map(
    [...index.entities].map(([id, { value }]) => [id, value]),
  );
  for (const [position, entity] of document.entities.entries()) {
    const outgoing = index.outgoing.get(entity.id) ?? [];
    const capabilityPath = ['entities', position, 'capabilities'];
    if (entity.category === 'role') {
      if (entity.capabilities && !isCapabilityRole(entity))
        addIssue(
          ctx,
          'role.capability.forbidden',
          capabilityPath,
          'Only domain and third-party roles can declare capabilities.',
          entity.id,
        );
      if (
        isCapabilityRole(entity) &&
        !entity.capabilities?.length &&
        index.targetsOfEvidence.has(entity.id)
      )
        addIssue(
          ctx,
          'role.capability.required',
          capabilityPath,
          'Referenced boundary role requires an operation contract.',
          entity.id,
        );
      const unique = (names: string[], path: (string | number)[]) => {
        if (new Set(names).size !== names.length)
          addIssue(
            ctx,
            'role.capability.duplicate',
            path,
            'Operation names, field names and error codes must be unique within their list.',
            entity.id,
          );
      };
      unique(
        (entity.capabilities ?? []).map((op) => op.name),
        capabilityPath,
      );
      for (const [i, op] of (entity.capabilities ?? []).entries()) {
        for (const key of ['inputs', 'outputs'] as const)
          unique(
            op[key].map((f) => f.name),
            [...capabilityPath, i, key],
          );
        unique(
          op.errors.map((e) => e.code),
          [...capabilityPath, i, 'errors'],
        );
        for (const [j, change] of (op.storyStateChanges ?? []).entries()) {
          const target = entityOf(index, change.entityRef)?.attributes?.find(
            ({ name }) => name === change.field,
          );
          const identity = op.outputs.find(
            ({ name }) => name === change.instanceIdOutput,
          );
          const before = op.outputs.find(
            ({ name }) => name === change.beforeOutput,
          );
          const after = op.outputs.find(
            ({ name }) => name === change.afterOutput,
          );
          if (
            !target ||
            target.name === 'id' ||
            identity?.valueType !== 'id' ||
            before?.valueType !== target.valueType ||
            after?.valueType !== target.valueType ||
            identity === before ||
            identity === after ||
            before === after
          )
            addIssue(
              ctx,
              'role.capability.storyStateChange',
              [...capabilityPath, i, 'storyStateChanges', j],
              '业务状态变化需要已声明的目标字段、独立的对象 ID 输出和两个与目标字段同类型的不同输出。',
              entity.id,
            );
        }
      }
    }
    for (const [i, attr] of (entity.attributes ?? []).entries()) {
      if (attr.immutable && entity.category !== 'participant')
        addIssue(
          ctx,
          'attribute.shape',
          ['entities', position, 'attributes', i, 'immutable'],
          'Only participant attributes can be immutable.',
          entity.id,
        );
      const issue =
        attr.source?.kind === 'capability-output'
          ? validateAttributeSource(entity, attr, entities, outgoing)
          : contractSourceIssue(entity, attr.source, entities);
      if (issue)
        addIssue(
          ctx,
          issue.code ?? 'attribute.source',
          ['entities', position, 'attributes', i, 'source'],
          issue.reason,
          entity.id,
        );
    }
    validateAttributes(entity, position, index, ctx);
    if (
      entity.category === 'evidence' &&
      entity.kind !== 'other_evidence' &&
      entity.stage !== undefined &&
      entity.stage !== EVIDENCE_KIND_DEFINITIONS[entity.kind].stage
    ) {
      addIssue(
        ctx,
        'entity.shape',
        ['entities', position, 'stage'],
        'Evidence stage must match its kind.',
        entity.id,
      );
    }

    for (const { code, path, message } of collectPlacementIssues(
      entity,
      entities,
      outgoing,
    )) {
      addIssue(ctx, code, ['entities', position, ...path], message, entity.id);
    }
    if (entity.category === 'context')
      validateContextRoots(entity, position, index, ctx);
  }
};
