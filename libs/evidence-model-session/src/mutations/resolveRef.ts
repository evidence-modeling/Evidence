import {
  ENTITY_ID_PATTERN,
  type DomainModelDocument,
  type EntityAST,
} from '@evidence/schema';
import { fail } from './guards.js';

type EntityKind = EntityAST['kind'];

function lookup(
  model: DomainModelDocument,
  ref: string,
  rejectAmbiguous: boolean,
  visibleKeyIds?: ReadonlySet<string>,
): EntityAST | undefined {
  // A syntactically valid UUID can also be a business key.
  const canCollide =
    visibleKeyIds?.size !== 0 &&
    /^[a-f]/.test(ref) &&
    ENTITY_ID_PATTERN.test(ref);
  let match: EntityAST | undefined;
  for (const entity of model.entities) {
    if (
      entity.id !== ref &&
      (entity.key !== ref || (visibleKeyIds && !visibleKeyIds.has(entity.id)))
    )
      continue;
    if (!canCollide) return entity;
    if (match) {
      if (rejectAmbiguous)
        fail(
          'entity.shape',
          `实体引用 '${ref}' 同时匹配不同对象的 ID 和业务键。`,
          [],
          { kind: 'entity', reference: ref },
        );
      return undefined;
    }
    match = entity;
  }
  return match;
}

/** For queries and diagnostic lookups; an ambiguous reference has no match. */
export function findEntityByRef(
  model: DomainModelDocument,
  ref: string,
): EntityAST | undefined {
  return lookup(model, ref, false);
}

export function resolveExistingEntityInDraft(
  model: DomainModelDocument,
  ref: string,
  visibleKeyIds?: ReadonlySet<string>,
): EntityAST | undefined {
  return lookup(model, ref, true, visibleKeyIds);
}

export function resolveEntityInDraft(
  model: DomainModelDocument,
  ref: string,
  expectedKind?: EntityKind | readonly EntityKind[],
): EntityAST {
  const entity = resolveExistingEntityInDraft(model, ref);
  if (!entity)
    return fail('entity.notFound', `找不到业务对象 ${ref}。`, [], {
      kind: 'entity',
      reference: ref,
    });
  if (
    expectedKind &&
    !(
      typeof expectedKind === 'string' ? [expectedKind] : expectedKind
    ).includes(entity.kind)
  )
    return fail('entity.shape', `业务对象 ${ref} 的类型应为 ${expectedKind}。`);
  return entity;
}

export const entityIdOf = (model: DomainModelDocument, ref: string) =>
  resolveEntityInDraft(model, ref).id;
