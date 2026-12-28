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
import {
  allocateEntityIdentities,
  createEntityMutator,
  createContractMutator,
  replaceContextRootsMutator,
  type EntityIdentity,
} from '../mutations/entityMutations.js';
import { fail, requireContext, requireEntity } from '../mutations/guards.js';
import type { CommandLocations } from './locations.js';

/** Only earlier creations are visible by key; allocation never grants visibility. */
export class ExecutionContext {
  private readonly symbols = new Map<string, string>();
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
    this.identities = keys.length ? allocateEntityIdentities(before, keys) : [];
  }
  resolve(ref: string) {
    const { draft, symbols, allowed } = this;
    const e = requireEntity(draft, symbols.get(ref) ?? ref);
    if (allowed && !allowed.has(e.category === 'context' ? e.id : e.contextRef))
      fail('transaction.invalidSource', '对象不在授权上下文内。');
    return e;
  }
  readonly id = (ref: string) => this.resolve(ref).id;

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
      symbols,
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
      ...(raw.category === 'evidence' &&
        raw.roleRefs && { roleRefs: raw.roleRefs.map(id) }),
      ...(raw.category === 'evidence' &&
        raw.callbackRoleRefs && {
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
    symbols.set(entity.key, entity.id);
    newIds.add(entity.id);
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
