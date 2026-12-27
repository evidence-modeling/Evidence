import {
  isAllowedPlaysRoleEndpoints,
  isAllowedReferenceEndpoints,
  isAllowedSignsEndpoints,
  isAllowedRoleContext,
  buildStoryDependencyGraph,
} from '@evidence/model-core';
import {
  hasGrant,
  MAX_PLAN_OPERATIONS,
  type ChangeCommand,
  type ChangePlan,
  type ConfirmedIdentity,
  type ModelVersion,
  type PlanScope,
  type RepresentationGrant,
} from '@evidence/model-core/change-plan';
import {
  slugifyIdentifier,
  type DomainModelDocument,
  type EntityAST,
  type EntityCreation,
  type RelationshipAST,
} from '@evidence/schema';
import type { Diagnostic, Position } from '@evidence/language';

export class CompileError extends Error {
  constructor(
    readonly diagnostic: Diagnostic,
    readonly needsFacts = false,
  ) {
    super(diagnostic.message);
  }
}
export function reject(
  pos: Position,
  code: string,
  message: string,
  candidates?: string[],
  needsFacts = false,
): never {
  throw new CompileError(
    {
      line: pos.line,
      column: pos.column,
      code,
      message,
      ...(candidates?.length && { candidates }),
    },
    needsFacts,
  );
}

type CreationFields<T> = T extends unknown
  ? Omit<T, 'type' | 'label' | 'key' | 'name'>
  : never;
const endpoints = {
  plays_role: isAllowedPlaysRoleEndpoints,
  references: isAllowedReferenceEndpoints,
  signs: isAllowedSignsEndpoints,
};
const triple = (source: string, kind: string, target: string) =>
  `${source}:${kind}:${target}`;

export class PlanBuilder {
  private readonly entities = new Map<string, EntityAST>();
  private readonly created = new Set<string>();
  private readonly keys = new Set<string>();
  private readonly links = new Set<string>();
  private readonly grants = new Set<string>();
  private readonly reads = new Set<string>();
  private readonly writes = new Set<string>();
  private readonly affected = new Set<string>();
  private readonly commands: ChangeCommand[] = [];
  private readonly sourceMap: Position[] = [];
  private readonly requiredDecisions: RepresentationGrant[] = [];
  private readonly contexts: Set<string> | undefined;

  constructor(
    readonly model: DomainModelDocument,
    readonly base: ModelVersion,
    readonly scope: PlanScope,
  ) {
    this.contexts =
      scope.contexts === 'all' ? undefined : new Set(scope.contexts);
    for (const e of model.entities) {
      this.keys.add(e.key);
      if (
        !this.contexts ||
        this.contexts.has(e.category === 'context' ? e.id : e.contextRef)
      )
        this.entities.set(e.id, e);
    }
    for (const e of model.relationships) {
      if ((e.flowKind ?? 'primary') !== 'primary') continue;
      this.links.add(triple(e.sourceRef, e.kind, e.targetRef));
      for (const id of e.representativeRefs ?? [])
        this.grants.add(triple(e.sourceRef, id, e.targetRef));
    }
  }

  private affectedFlows() {
    if (!this.writes.size) return [];
    const { stories, domainStories, journeys } = this.model;
    const affected = new Set<string>();
    for (const story of stories) {
      if (
        this.affected.has(story.primaryContextRef) ||
        story.steps.some(
          (step) =>
            this.writes.has(step.workObjectRef) ||
            this.writes.has(step.actorRef),
        ) ||
        story.fixtures?.some((f) => this.writes.has(f.workObjectRef))
      )
        affected.add(story.id);
    }
    if (affected.size) {
      const dependencies = buildStoryDependencyGraph(stories);
      for (const id of affected)
        dependencies.forEachOutNeighbor(id, (child) => {
          affected.add(child);
        });
    }
    for (const read of this.model.readStories)
      if (
        this.affected.has(read.primaryContextRef) ||
        read.steps.some(
          (step) =>
            this.writes.has(step.actorRef) ||
            this.writes.has(step.targetEntityRef),
        )
      )
        affected.add(read.id);
    for (const story of domainStories ?? [])
      if (this.affected.has(story.contextRef)) affected.add(story.id);
    for (const j of journeys)
      if (
        affected.has(j.rootStoryId) ||
        j.prerequisites?.some((id) => affected.has(id)) ||
        j.prerequisiteBindings.some(
          (b) => b.providerStoryId && affected.has(b.providerStoryId),
        ) ||
        j.roleBindings.some((b) => affected.has(b.providerStoryId))
      )
        affected.add(j.id);
    return [...affected];
  }
  finish(): ChangePlan {
    return {
      base: this.base,
      commands: this.commands,
      sourceMap: this.sourceMap,
      reads: [...this.reads],
      writes: [...this.writes],
      requiredDecisions: this.requiredDecisions,
      affectedFlows: this.affectedFlows(),
    };
  }
  emit(pos: Position, command: ChangeCommand, ...writes: string[]) {
    if (this.commands.length >= MAX_PLAN_OPERATIONS)
      reject(pos, 'limit.operations', '展开超过 512 个操作，请分段建模。');
    this.commands.push(command);
    this.sourceMap.push({ line: pos.line, column: pos.column });
    for (const id of writes) {
      this.writes.add(id);
      const e = this.entities.get(id);
      if (e) this.affected.add(e.category === 'context' ? e.id : e.contextRef);
    }
  }
  resolve(pos: Position, id: string) {
    const entity = this.entities.get(id);
    if (!entity) reject(pos, 'scope.denied', '对象不在授权范围内。');
    if (!this.created.has(id)) this.reads.add(id);
    return entity;
  }
  private candidates(
    category: EntityAST['category'],
    context?: string,
    kind?: EntityAST['kind'],
  ) {
    return [...this.entities.values()].filter(
      (e) =>
        e.category === category &&
        (!kind || kind === e.kind) &&
        (!context || (e.category !== 'context' && e.contextRef === context)),
    );
  }
  find(
    pos: Position,
    category: EntityAST['category'],
    label: string,
    context?: string,
    kind?: EntityAST['kind'],
  ) {
    const candidates = this.candidates(category, context, kind);
    const matches = candidates.filter(
      (e) =>
        e.label === label || e.name === label || e.aliases?.includes(label),
    );
    if (!matches.length)
      reject(
        pos,
        `${category}.notFound`,
        `未找到「${label}」。`,
        candidates.slice(0, 10).map((e) => e.label),
      );
    if (matches.length > 1)
      reject(
        pos,
        'identity.ambiguous',
        `请区分同名对象「${label}」。`,
        matches.slice(0, 10).map((e) => e.key),
        true,
      );
    return this.resolve(pos, matches[0].id);
  }
  private unique(
    pos: Position,
    fields: CreationFields<EntityCreation>,
    label: string,
    except?: string,
  ) {
    const matches = this.candidates(
      fields.category,
      fields.category === 'context' ? undefined : fields.contextRef,
    ).filter(
      (e) =>
        e.id !== except &&
        (e.label === label || e.name === label || e.aliases?.includes(label)),
    );
    if (matches.length)
      reject(
        pos,
        'identity.ambiguous',
        `「${label}」已存在，请确认身份后使用已有对象或明确区分新对象。`,
        matches.slice(0, 10).map((e) => e.key),
        true,
      );
  }
  create(pos: Position, label: string, fields: CreationFields<EntityCreation>) {
    if (fields.category === 'context' && !this.scope.createContexts)
      reject(pos, 'scope.denied', '未授权创建上下文。');
    if (fields.category === 'role') {
      const owner = this.resolve(pos, fields.contextRef);
      if (owner.category !== 'context' || !isAllowedRoleContext(fields, owner))
        reject(pos, 'role.context', '该上下文不允许此种角色。');
    }
    this.unique(pos, fields, label);
    const prefix = `${fields.category}.${slugifyIdentifier(label).slice(0, 40).replace(/-$/, '') || 'n'}`;
    let key = prefix;
    for (let i = 2; this.keys.has(key); i++) key = `${prefix}-${i}`;
    this.keys.add(key);
    const entity: EntityCreation = {
      type: 'entity',
      key,
      name: key,
      label,
      ...fields,
    };
    const symbol: EntityAST = { ...entity, id: key };
    this.entities.set(key, symbol);
    this.created.add(key);
    this.emit(
      pos,
      { op: 'create', entity },
      key,
      ...(fields.category === 'participant' ||
      (fields.kind === 'contract' && fields.category === 'evidence')
        ? [fields.contextRef]
        : []),
    );
    return symbol;
  }
  rename(pos: Position, entity: EntityAST, label: string) {
    if (this.created.has(entity.id))
      reject(pos, 'change.new', '请直接修改创建语句。');
    if (entity.label !== label) {
      this.unique(pos, entity, label, entity.id);
      this.entities.set(entity.id, { ...entity, label });
      this.emit(pos, { op: 'rename', ref: entity.id, label }, entity.id);
    }
    return this.resolve(pos, entity.id);
  }
  linked(source: string, kind: RelationshipAST['kind'], target: string) {
    return this.links.has(triple(source, kind, target));
  }
  link(
    pos: Position,
    kind: RelationshipAST['kind'],
    source: EntityAST,
    target: EntityAST,
  ) {
    if (source.id === target.id || !endpoints[kind](source, target))
      reject(
        pos,
        'relationship.endpoint',
        `「${source.label}」不能以 ${kind} 指向「${target.label}」。`,
      );
    if (this.linked(source.id, kind, target.id)) return;
    this.links.add(triple(source.id, kind, target.id));
    this.emit(
      pos,
      { op: 'link', kind, sourceRef: source.id, targetRef: target.id },
      source.id,
      target.id,
    );
  }
  represent(
    pos: Position,
    editor: EntityAST,
    principal: EntityAST,
    role: EntityAST,
  ) {
    if (
      editor.id === principal.id ||
      !this.linked(principal.id, 'plays_role', role.id)
    )
      reject(
        pos,
        'representation.assignment',
        '请先指定被代表方承担的角色，且经办人不能是本人。',
      );
    const key = triple(principal.id, editor.id, role.id);
    if (this.grants.has(key)) return;
    const identity = (e: EntityAST): ConfirmedIdentity => {
      if (!this.created.has(e.id) || e.category === 'context') return e.id;
      const context = this.resolve(pos, e.contextRef);
      return {
        label: e.label,
        context: this.created.has(context.id) ? context.label : context.id,
      };
    };
    const grant = {
      principal: identity(principal),
      representative: identity(editor),
      role: identity(role),
    };
    if (!hasGrant(this.scope, grant))
      reject(
        pos,
        'representation.unconfirmed',
        `请确认「${editor.label}」可代表「${principal.label}」经办「${role.label}」。`,
        undefined,
        true,
      );
    this.requiredDecisions.push(grant);
    this.grants.add(key);
    this.emit(
      pos,
      {
        op: 'represent',
        principalRef: principal.id,
        representativeRef: editor.id,
        roleRef: role.id,
      },
      principal.id,
      role.id,
    );
  }
}
