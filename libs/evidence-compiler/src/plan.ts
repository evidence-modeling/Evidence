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
  type AuthoringCommand,
  type AuthoringPlan,
  type PlannedCommand,
  type ConfirmedIdentity,
  type ModelVersion,
  type RepresentationGrant,
} from '@evidence/model-core/change-plan';
import {
  slugifyIdentifier,
  type AttributeAST,
  type DomainModelDocument,
  type EntityAST,
  type EntityCreation,
  type RelationshipAST,
} from '@evidence/schema';
import type { Diagnostic, Position } from '@evidence/language';
import type { CompileScope } from './index.js';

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
  private readonly removed = new Set<string>();
  private readonly keys = new Set<string>();
  private readonly links = new Set<string>();
  private readonly grants = new Set<string>();
  private readonly reads = new Set<string>();
  private readonly writes = new Set<string>();
  private readonly affected = new Set<string>();
  private readonly commands: PlannedCommand<AuthoringCommand>[] = [];
  private readonly requiredDecisions: RepresentationGrant[] = [];
  private readonly contexts: Set<string> | undefined;

  constructor(
    readonly model: DomainModelDocument,
    readonly base: ModelVersion,
    readonly scope: CompileScope,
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
    const { domainStories } = this.model;
    let storyChanges:
      | Map<string, DomainModelDocument['stories'][number]>
      | undefined;
    let journeyChanges:
      | Map<string, DomainModelDocument['journeys'][number]>
      | undefined;
    for (const { command } of this.commands) {
      if (command.op === 'story') {
        storyChanges ??= new Map(
          this.model.stories.map((story) => [story.id, story]),
        );
        storyChanges.set(command.story.id, command.story);
      }
      if (command.op === 'journey') {
        journeyChanges ??= new Map(
          this.model.journeys.map((journey) => [journey.id, journey]),
        );
        journeyChanges.set(command.journey.id, command.journey);
      }
    }
    const affected = new Set<string>();
    for (const story of storyChanges?.values() ?? this.model.stories) {
      if (
        this.writes.has(story.id) ||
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
      const dependencies = buildStoryDependencyGraph(
        storyChanges?.values() ?? this.model.stories,
      );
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
    for (const j of journeyChanges?.values() ?? this.model.journeys)
      if (
        this.writes.has(j.id) ||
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
  finish(): AuthoringPlan {
    return {
      base: this.base,
      commands: this.commands,
      reads: [...this.reads],
      writes: [...this.writes],
      requiredDecisions: this.requiredDecisions,
      affectedFlows: this.affectedFlows(),
    };
  }
  emit(pos: Position, command: AuthoringCommand, ...writes: string[]) {
    if (this.commands.length >= MAX_PLAN_OPERATIONS)
      reject(pos, 'limit.operations', '展开超过 512 个操作，请分段建模。');
    const planned: PlannedCommand<AuthoringCommand> = {
      command,
      origin: { kind: 'eml', line: pos.line, column: pos.column },
    };
    this.commands.push(planned);
    for (const id of writes) {
      this.writes.add(id);
      const e = this.entities.get(id);
      if (e) this.affected.add(e.category === 'context' ? e.id : e.contextRef);
    }
    return planned;
  }
  read(id: string) {
    this.reads.add(id);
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
  findLink(
    pos: Position,
    kind: RelationshipAST['kind'],
    source: EntityAST,
    target: EntityAST,
  ) {
    let edge: RelationshipAST | undefined;
    for (const candidate of this.model.relationships) {
      if (
        candidate.kind !== kind ||
        candidate.sourceRef !== source.id ||
        candidate.targetRef !== target.id ||
        (candidate.flowKind ?? 'primary') !== 'primary' ||
        this.removed.has(candidate.id)
      )
        continue;
      if (edge)
        reject(
          pos,
          'identity.ambiguous',
          '存在多条同类型的主关系，请先核对要修改的关系。',
          undefined,
          true,
        );
      edge = candidate;
    }
    if (!edge)
      reject(
        pos,
        'relationship.notFound',
        '找不到这两个业务对象之间的指定主关系。',
      );
    this.read(edge.id);
    return edge;
  }
  requireRule(pos: Position, ref: string) {
    const rule = this.model.rules.find(
      ({ id }) => id === ref && !this.removed.has(id),
    );
    if (!rule) reject(pos, 'rule.notFound', '找不到此规则。');
    this.resolve(pos, rule.contextRef);
    this.read(rule.id);
    return rule;
  }
  findRule(pos: Position, context: string, label: string) {
    const matches = this.model.rules.filter(
      (rule) =>
        rule.contextRef === context &&
        rule.label === label &&
        !this.removed.has(rule.id),
    );
    if (matches.length !== 1)
      reject(
        pos,
        matches.length ? 'identity.ambiguous' : 'rule.notFound',
        `无法唯一定位规则「${label}」。`,
        undefined,
        matches.length > 1,
      );
    return this.requireRule(pos, matches[0].id);
  }
  remove(
    pos: Position,
    kind: Extract<AuthoringCommand, { op: 'remove' }>['kind'],
    ref: string,
  ) {
    if (this.scope.contexts !== 'all')
      reject(pos, 'scope.denied', '移除可能影响其他上下文，需要完整模型范围。');
    if (this.created.has(ref) || this.removed.has(ref) || this.writes.has(ref))
      reject(pos, 'change.conflict', '不能移除当前稿中新增或已变更的对象。');
    let impacted: string[] = [];
    if (kind === 'entity') {
      const entity = this.resolve(pos, ref);
      if (entity.category !== 'context') impacted = [entity.contextRef];
      this.entities.delete(ref);
    } else if (kind === 'rule') {
      const rule = this.requireRule(pos, ref);
      impacted = [
        rule.target?.entityRef ?? rule.trigger?.subjectRef ?? rule.contextRef,
      ];
    } else if (kind === 'relationship') {
      const edge = this.model.relationships.find(({ id }) => id === ref);
      if (!edge) reject(pos, 'relationship.notFound', '找不到此关系。');
      this.links.delete(triple(edge.sourceRef, edge.kind, edge.targetRef));
      impacted = [edge.sourceRef, edge.targetRef];
    }
    this.removed.add(ref);
    this.emit(pos, { op: 'remove', kind, ref }, ref, ...impacted);
  }
  revokeRepresentation(
    pos: Position,
    editor: EntityAST,
    principal: EntityAST,
    role: EntityAST,
  ) {
    const edge = this.findLink(pos, 'plays_role', principal, role);
    const key = triple(principal.id, editor.id, role.id);
    if (
      !edge.representativeRefs?.includes(editor.id) ||
      !this.grants.delete(key)
    )
      reject(
        pos,
        'representation.notFound',
        '该参与方在此角色中没有这份经办授权。',
      );
    this.emit(
      pos,
      {
        op: 'revoke_representation',
        representativeRef: editor.id,
        principalRef: principal.id,
        roleRef: role.id,
      },
      principal.id,
      editor.id,
      role.id,
      edge.id,
    );
  }
  declareFields(pos: Position, entity: EntityAST, fields: AttributeAST[]) {
    const current = this.resolve(pos, entity.id);
    if (current.category !== 'evidence')
      reject(pos, 'type.entity', '只能补充现有凭证定义的字段。');
    this.emit(
      pos,
      { op: 'declare_fields', ref: current.id, fields },
      current.id,
    );
    const updated = {
      ...current,
      attributes: [...(current.attributes ?? []), ...fields],
    };
    this.entities.set(current.id, updated);
    return updated;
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
    if (!hasGrant(this.scope, grant)) {
      const describe = (e: EntityAST) =>
        e.category === 'context'
          ? e.label
          : `${this.resolve(pos, e.contextRef).label} / ${e.label}`;
      const question = `请确认「${describe(editor)}」可代表「${describe(principal)}」经办「${describe(role)}」。`;
      if (!this.scope.requestRepresentation)
        reject(pos, 'representation.unconfirmed', question, undefined, true);
      this.scope.requestRepresentation(grant, question);
    }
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
