import {
  EntityCreationSchema,
  type DomainModelDocument,
  type EntityAST,
  type EntityCreation,
} from '@evidence/schema';
import type {
  ConfirmedIdentity,
  PlanExecutionScope,
  PlannedCommand,
} from '@evidence/model-core/change-plan';
import { EntityRefSchema } from '@evidence/model-core/host-inputs';
import {
  reserveEntityIdentities,
  createEntityMutator,
  createContractMutator,
  deleteEntitiesMutator,
  replaceContextRootsMutator,
  type EntityIdentity,
} from '../mutations/entityMutations.js';
import { fail, requireContext } from '../mutations/guards.js';
import { resolveExistingEntityInDraft } from '../mutations/resolveRef.js';
import type { CommandLocations } from './locations.js';

/** Only earlier creations are visible by key; allocation never grants visibility. */
export class ExecutionContext {
  private readonly newIds = new Set<string>();
  private readonly newRoots = new Map<string, string[]>();
  private readonly identities: EntityIdentity[];
  private nextIdentity = 0;
  readonly allowed: Set<string> | undefined;
  constructor(
    readonly draft: DomainModelDocument,
    readonly scope: PlanExecutionScope,
    readonly locations: CommandLocations,
    before: DomainModelDocument,
    commands: readonly PlannedCommand[],
  ) {
    this.allowed =
      scope.contexts === 'all' ? undefined : new Set(scope.contexts);
    const keys = commands.flatMap(({ command }) =>
      command.op === 'create' ? [command.entity.key] : [],
    );
    this.identities = keys.length ? reserveEntityIdentities(before, keys) : [];
  }
  resolve(raw: string) {
    const ref = EntityRefSchema.parse(raw);
    const { draft, newIds, allowed } = this;
    // Resolve against the live draft so renames never leave stale key aliases.
    const e = resolveExistingEntityInDraft(draft, ref, newIds);
    if (!e)
      fail('entity.notFound', `unknown entity '${ref}'.`, [], {
        kind: 'entity',
        reference: ref,
      });
    if (allowed && !allowed.has(e.category === 'context' ? e.id : e.contextRef))
      fail('transaction.invalidSource', '对象不在授权上下文内。');
    return e;
  }
  readonly id = (ref: string) => this.resolve(ref).id;

  trackHostCreations(previousLength: number) {
    // Entity-creating host commands append; edits and deletions do not add IDs.
    const { entities } = this.draft;
    for (let i = previousLength; i < entities.length; i++)
      this.newIds.add(entities[i].id);
  }

  identity(e: EntityAST): ConfirmedIdentity {
    const { newIds } = this;
    if (!newIds.has(e.id) || e.category === 'context') return e.id;
    const owner = this.resolve(e.contextRef);
    return {
      label: e.label,
      context: newIds.has(owner.id) ? owner.label : owner.id,
    };
  }
  create(raw: EntityCreation) {
    const {
      draft,
      scope,
      id,
      identities,
      allowed,
      newIds,
      newRoots,
      locations,
    } = this;

    if (raw.category === 'context' && !scope.createContexts)
      fail('transaction.invalidSource', '未授权创建上下文。');
    const parsed = EntityCreationSchema.parse({
      ...raw,
      ...(raw.category !== 'context' && {
        contextRef: id(raw.contextRef),
      }),
      ...((raw.category === 'evidence' || raw.category === 'participant') &&
        Array.isArray(raw.roleRefs) && { roleRefs: raw.roleRefs.map(id) }),
      ...(raw.category === 'evidence' &&
        Array.isArray(raw.callbackRoleRefs) && {
          callbackRoleRefs: raw.callbackRoleRefs.map(id),
        }),
      ...(raw.category === 'evidence' &&
        raw.responsibleRoleRef && {
          responsibleRoleRef: id(raw.responsibleRoleRef),
        }),
    });
    const entity = { ...parsed, ...identities[this.nextIdentity++] };
    locations.positions.set(entity.id, locations.at);
    if (entity.category === 'evidence' && entity.kind === 'contract')
      createContractMutator(draft, entity);
    else createEntityMutator(draft, entity);
    if (entity.category === 'context') allowed?.add(entity.id);
    if (entity.category === 'participant') {
      const roots = newRoots.get(entity.contextRef) ?? [];
      roots.push(entity.id);
      newRoots.set(entity.contextRef, roots);
    }
    newIds.add(entity.id);
  }
  removeEntity(ref: string) {
    const entity = this.resolve(ref);
    deleteEntitiesMutator(this.draft, [entity.id]);
    this.newIds.delete(entity.id);
    if (entity.category === 'context') this.newRoots.delete(entity.id);
    if (entity.category !== 'participant') return;
    const roots = this.newRoots.get(entity.contextRef);
    if (!roots) return;
    const index = roots.indexOf(entity.id);
    if (index !== -1) roots.splice(index, 1);
    if (!roots.length) this.newRoots.delete(entity.contextRef);
  }
  flushRoots() {
    const { draft, newRoots, locations } = this;
    for (const [contextId, added] of newRoots) {
      const context = requireContext(draft, contextId);
      locations.at = locations.positions.get(added[0]) ?? locations.at;
      replaceContextRootsMutator(draft, contextId, [
        ...(context.rootRefs ?? []),
        ...added,
      ]);
    }
    newRoots.clear();
  }
}
