import { storyCompositions } from '../story/storySourceBusiness.js';
import { isAllowedRoleContext } from '../validation/validateEntity.js';
import {
  isAllowedPlaysRoleEndpoints,
  isAllowedReferenceEndpoints,
  isAllowedSignsEndpoints,
} from '../validation/validateRelationship.js';
import { buildStoryDependencyGraph } from '../queries/storyLineage.js';
import {
  hasGrant,
  MAX_PLAN_OPERATIONS,
  type AuthoringCommand,
  type AuthoringEntityCreation,
  type AuthoringPlan,
  type PlannedCommand,
  type ConfirmedIdentity,
  type ModelVersion,
  type RepresentationGrant,
  type RuleAuthoringChange,
  type PlanScope,
  type CommandOrigin,
} from '../changePlan.js';
import {
  digestCanonicalJson,
  isPartyRole,
  slugifyIdentifier,
  RuleASTSchema,
  type RuleAST,
  type AttributeAST,
  type ParticipantAccess,
  type Delivery,
  type DomainJourneyAST,
  type DomainModelDocument,
  type EntityAST,
  type RelationshipAST,
  type ContextEntityAST,
  type RoleEntityAST,
} from '@evidence/schema';
import { FlowDrafts } from './flows.js';
import { reject } from './diagnostics.js';

export interface PlanningScope extends PlanScope {
  /** Request a decision, never grant it. The session checks host grants at execution. */
  requestRepresentation?: (
    grant: RepresentationGrant,
    question: string,
  ) => void;
}
export interface PlanInput {
  model: DomainModelDocument;
  base: ModelVersion;
  scope: PlanningScope;
}
export function createPlanBuilder(input: PlanInput) {
  return new PlanBuilder(input);
}
type Payload<Op extends AuthoringCommand['op']> = Extract<
  AuthoringCommand,
  { op: Op }
>;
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

export type PlanningFlows = ReturnType<PlanBuilder['flows']>;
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
  private readonly variations: PlannedCommand<Payload<'spawn_variation'>>[] =
    [];
  private overflow?: CommandOrigin;
  private readonly requiredDecisions: RepresentationGrant[] = [];
  private readonly contexts: Set<string> | undefined;

  private readonly model: DomainModelDocument;
  readonly base: ModelVersion;
  private readonly scope: PlanningScope;
  constructor({ model, base, scope }: PlanInput) {
    if (base.digest !== digestCanonicalJson(model))
      reject(undefined, 'base.stale', '模型已改变，请重新读取。');
    this.model = model;
    this.base = base;
    this.scope = scope;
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

  private drafts?: FlowDrafts;
  flows(
    origin: CommandOrigin,
  ): Pick<
    FlowDrafts,
    | 'story'
    | 'journey'
    | 'resolve'
    | 'find'
    | 'newId'
    | 'saveStory'
    | 'source'
    | 'findSource'
    | 'newSourceId'
    | 'saveSource'
    | 'saveJourney'
    | 'rename'
  > {
    this.requireFlowScope(origin);
    return (this.drafts ??= new FlowDrafts(this.model, this.reads));
  }
  private affectedFlows(
    commands: PlannedCommand<AuthoringCommand>[],
    writes: Set<string>,
  ) {
    if (!writes.size) return [];
    const { domainStories } = this.model;
    let storyChanges:
      | Map<string, DomainModelDocument['stories'][number]>
      | undefined;
    let journeyChanges: Map<string, DomainJourneyAST> | undefined;
    for (const { command } of commands) {
      if (command.op === 'story') {
        storyChanges ??= new Map(
          this.model.stories.map((story) => [story.id, story]),
        );
        storyChanges.set(command.story.id, command.story);
      }
      if (command.op === 'journey') {
        journeyChanges ??= new Map(
          storyCompositions(this.model).map((journey) => [journey.id, journey]),
        );
        journeyChanges.set(command.journey.id, command.journey);
      }
    }
    const affected = new Set<string>();
    for (const story of storyChanges?.values() ?? this.model.stories) {
      if (
        writes.has(story.id) ||
        this.affected.has(story.primaryContextRef) ||
        story.steps.some(
          (step) => writes.has(step.workObjectRef) || writes.has(step.actorRef),
        ) ||
        story.fixtures?.some((f) => writes.has(f.workObjectRef))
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
    // The dependency graph only indexes issuance. New sources and queries also affect their enclosing scenes.
    for (const { command } of commands) {
      if (command.op === 'author_sources')
        for (const source of command.sources) affected.add(source.id);
      if (
        command.op === 'remove' &&
        (command.kind === 'story' || command.kind === 'journey')
      )
        affected.add(command.ref);
    }
    for (const read of this.model.readStories)
      if (
        this.affected.has(read.primaryContextRef) ||
        read.steps.some(
          (step) =>
            writes.has(step.actorRef) || writes.has(step.targetEntityRef),
        )
      )
        affected.add(read.fulfillmentStoryRef ?? read.id);
    for (const story of domainStories ?? [])
      if (
        this.affected.has(story.contextRef) ||
        story.steps.some(
          (step) =>
            writes.has(step.entityRef) || writes.has(step.actingRoleRef),
        )
      )
        affected.add(story.id);
    for (const j of journeyChanges?.values() ?? storyCompositions(this.model))
      if (
        writes.has(j.id) ||
        affected.has(j.rootStoryId) ||
        j.prerequisites?.some((id) => affected.has(id)) ||
        j.prerequisiteBindings.some(
          (b) => b.providerStoryId && affected.has(b.providerStoryId),
        ) ||
        j.roleBindings.some((b) => affected.has(b.providerStoryId))
      )
        affected.add(j.id);
    // Inline operations and overrides run in private helpers. Report their
    // authored owners and walk calls transitively, regardless of catalog order.
    const callers = new Map<string, Set<string>>();
    const link = (provider: string, consumer: string) => {
      let ids = callers.get(provider);
      if (!ids) callers.set(provider, (ids = new Set()));
      ids.add(consumer);
    };
    for (const story of this.model.businessStories ?? [])
      for (const scene of story.scenes)
        if (scene.kind !== 'narrative') link(scene.storyRef, story.id);
    for (const story of domainStories ?? [])
      for (const dependency of story.prerequisites ?? [])
        link(dependency.storyId, story.id);
    for (const story of this.model.readStories)
      for (const dependency of story.prerequisites ?? [])
        link(dependency.storyId, story.fulfillmentStoryRef ?? story.id);
    for (const story of this.model.storyCatalog?.sources ?? [])
      for (const scene of story.scenes)
        for (const step of scene.steps)
          if (step.kind === 'reference') link(step.storyRef, story.id);
    for (const id of affected)
      for (const caller of callers.get(id) ?? []) affected.add(caller);
    for (const id of this.model.storyCatalog?.generated ?? [])
      affected.delete(id);
    return [...affected];
  }
  build(): AuthoringPlan {
    // A compound operation may already have staged part of its commands.
    if (this.overflow) this.rejectOverflow(this.overflow);
    const commands = this.commands.slice();
    const writes = this.drafts ? new Set(this.writes) : this.writes;
    this.drafts?.appendTo(commands, writes);
    for (const entry of this.variations) {
      if (commands.length >= MAX_PLAN_OPERATIONS)
        this.rejectOverflow(entry.origin);
      commands.push(entry);
      writes.add(entry.command.storyId);
      if (entry.command.journeyId) writes.add(entry.command.journeyId);
    }
    const affectedFlows = this.affectedFlows(commands, writes);
    for (const { command } of this.variations)
      if (!affectedFlows.includes(command.sourceStoryId))
        affectedFlows.push(command.sourceStoryId);
    return {
      base: this.base,
      commands,
      reads: [...this.reads],
      writes: [...writes],
      requiredDecisions: this.requiredDecisions.slice(),
      affectedFlows,
    };
  }
  private rejectOverflow(pos: CommandOrigin): never {
    this.overflow ??= pos;
    reject(
      this.overflow,
      'limit.operations',
      `展开超过 ${MAX_PLAN_OPERATIONS} 个操作，请分段建模。`,
    );
  }
  private emit(
    pos: CommandOrigin,
    command: AuthoringCommand,
    ...writes: string[]
  ) {
    if (this.commands.length >= MAX_PLAN_OPERATIONS) this.rejectOverflow(pos);
    this.commands.push({ command, origin: pos });
    for (const id of writes) {
      this.writes.add(id);
      const e = this.entities.get(id);
      if (e) this.affected.add(e.category === 'context' ? e.id : e.contextRef);
    }
  }
  private read(id: string) {
    this.reads.add(id);
  }
  resolve<C extends EntityAST['category']>(
    pos: CommandOrigin,
    id: string,
    category: C,
  ): Extract<EntityAST, { category: C }>;
  resolve(pos: CommandOrigin, id: string): EntityAST;
  resolve(pos: CommandOrigin, id: string, category?: EntityAST['category']) {
    const entity = this.entities.get(id);
    if (!entity) reject(pos, 'scope.denied', '对象不在授权范围内。');
    if (category && entity.category !== category)
      reject(pos, 'type.entity', `需要${category}引用。`);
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
  find<C extends EntityAST['category']>(
    pos: CommandOrigin,
    category: C,
    label: string,
    context?: string,
    kind?: EntityAST['kind'],
  ): Extract<EntityAST, { category: C }>;
  find(
    pos: CommandOrigin,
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
    pos: CommandOrigin,
    fields: CreationFields<AuthoringEntityCreation>,
    label: string,
    except?: string,
  ) {
    const matches: EntityAST[] = [];
    for (const e of this.entities.values()) {
      if (e.category !== fields.category || e.id === except) continue;
      if (
        fields.category !== 'context' &&
        (e.category === 'context' || e.contextRef !== fields.contextRef)
      )
        continue;
      if (e.label === label || e.name === label || e.aliases?.includes(label))
        matches.push(e);
    }
    if (matches.length)
      reject(
        pos,
        'identity.ambiguous',
        `「${label}」已存在，请确认身份后使用已有对象或明确区分新对象。`,
        matches.slice(0, 10).map((e) => e.key),
        true,
      );
  }
  createContext(
    pos: CommandOrigin,
    { label, kind }: { label: string; kind: ContextEntityAST['kind'] },
  ) {
    return this.create(pos, label, { category: 'context', kind });
  }
  createParty(
    pos: CommandOrigin,
    { label, domain }: { label: string; domain: ContextEntityAST },
  ) {
    return this.create(pos, label, {
      category: 'participant',
      kind: 'party',
      contextRef: domain.id,
    });
  }
  createRole(
    pos: CommandOrigin,
    {
      label,
      kind,
      context,
      capabilities,
    }: {
      label: string;
      kind: RoleEntityAST['kind'];
      context: ContextEntityAST;
      capabilities?: Extract<
        AuthoringEntityCreation,
        { category: 'role' }
      >['capabilities'];
    },
  ) {
    return this.create(pos, label, {
      category: 'role',
      kind,
      contextRef: context.id,
      ...(capabilities && { capabilities }),
    });
  }
  assign(pos: CommandOrigin, source: EntityAST, target: EntityAST) {
    this.link(pos, 'plays_role', source, target);
  }
  create<C extends EntityAST['category']>(
    pos: CommandOrigin,
    label: string,
    fields: CreationFields<AuthoringEntityCreation> & { category: C },
    parentRef?: string,
  ): Extract<EntityAST, { category: C }>;
  create(
    pos: CommandOrigin,
    label: string,
    fields: CreationFields<AuthoringEntityCreation>,
    parentRef?: string,
  ) {
    if (fields.category === 'context' && !this.scope.createContexts)
      reject(pos, 'scope.denied', '未授权创建上下文。');
    if (fields.category !== 'context') {
      const context = this.resolve(pos, fields.contextRef, 'context');
      if (fields.category === 'participant' && context.kind !== 'domain')
        reject(pos, 'type.entity', '需要context.domain引用。');
      if (fields.category === 'role') {
        if (!isAllowedRoleContext(fields, context))
          reject(
            pos,
            'role.context',
            '业务域只接受 party 操作角色。domain 是计算能力，和 third_party 一样在引用它的合同或签约前情境声明。',
          );
        if (
          fields.capabilities &&
          fields.kind !== 'domain' &&
          fields.kind !== 'third_party'
        )
          reject(
            pos,
            'role.capability.forbidden',
            '仅 domain 或 third_party 可声明能力。保留当事方身份，另用 CapabilityOutput 把计算结果接到凭证字段。',
          );
      }
      if (fields.category === 'participant') {
        this.checkAccess(pos, context.id, fields.access);
      } else if (fields.category === 'evidence') {
        for (const id of fields.roleRefs ?? [])
          this.partyRole(pos, id, context.id);
      }
      if (fields.category === 'evidence') {
        if (fields.responsibleRoleRef)
          this.partyRole(pos, fields.responsibleRoleRef, context.id);
        if (fields.callbackRoleRefs) {
          const callbacks = new Set<string>();
          for (const id of fields.callbackRoleRefs) {
            const role = this.resolve(pos, id, 'role');
            if (
              fields.kind !== 'fulfillment_confirmation' ||
              role.kind !== 'third_party' ||
              role.contextRef !== context.id ||
              callbacks.has(id)
            )
              reject(
                pos,
                'confirmation.callback',
                '回调角色须为确认所在上下文内不同的第三方角色。',
              );
            callbacks.add(id);
          }
        }
      }
    }
    if (parentRef !== undefined) {
      const parent = this.resolve(pos, parentRef, 'participant');
      if (
        fields.category !== 'participant' ||
        fields.kind !== 'thing' ||
        fields.contextRef !== parent.contextRef
      )
        reject(
          pos,
          'resource.parent',
          '领域资源只能归属同一领域的参与方或业务对象。',
        );
    }
    label = label.trim();
    if (!label) reject(pos, 'type.text', '需要非空文本。');
    this.unique(pos, fields, label);
    const prefix = `${fields.category}.${slugifyIdentifier(label).slice(0, 40).replace(/-$/, '') || 'n'}`;
    let key = prefix;
    for (let i = 2; this.keys.has(key); i++) key = `${prefix}-${i}`;
    this.keys.add(key);
    const entity: AuthoringEntityCreation = {
      ...fields,
      type: 'entity',
      key,
      name: key,
      label,
    };
    const symbol: EntityAST = { ...entity, id: key };
    this.entities.set(key, symbol);
    this.created.add(key);
    if (parentRef !== undefined) {
      this.links.add(triple(key, 'references', parentRef));
      this.emit(pos, { op: 'create', entity, parentRef }, key, parentRef);
    } else {
      this.emit(
        pos,
        { op: 'create', entity },
        key,
        ...(fields.category === 'participant' ||
        (fields.kind === 'contract' && fields.category === 'evidence')
          ? [fields.contextRef]
          : []),
      );
    }
    return symbol;
  }
  partyRole(pos: CommandOrigin, id: string, context: string) {
    const role = this.resolve(pos, id, 'role');
    if (role.kind !== 'party')
      reject(pos, 'type.entity', '需要当事方角色；能力提供者不能代替责任方。');
    if (role.contextRef !== context)
      reject(
        pos,
        'role.foreign',
        '请选本上下文的当事方角色。同一主体可复用原 Party，按实际职责绑定本地角色；合同身份不授予领域写权限。',
      );
    return role.id;
  }
  private checkAccess(
    pos: CommandOrigin,
    contextId: string,
    access?: ParticipantAccess[],
  ) {
    for (const grant of access ?? []) {
      if (grant.scope === 'public') continue;
      for (const ref of grant.roleRefs) {
        if (grant.operation === 'read' || grant.operation === 'list') {
          if (!isPartyRole(this.resolve(pos, ref, 'role')))
            reject(pos, 'type.entity', '读取操作需要当事方角色。');
        } else this.partyRole(pos, ref, contextId);
      }
      if ('entitlementTypeRef' in grant)
        this.resolve(pos, grant.entitlementTypeRef, 'participant');
    }
  }
  changePolicy(
    pos: CommandOrigin,
    id: string,
    policy:
      | { access: ParticipantAccess[] | null }
      | { delivery: Delivery | null },
  ) {
    const entity = this.resolve(pos, id);
    if (this.created.has(id)) reject(pos, 'change.new', '请直接修改创建语句。');
    if ('access' in policy) {
      if (entity.category !== 'participant')
        reject(pos, 'type.entity', '只有领域资源可声明操作授权。');
      const access = policy.access ?? undefined;
      this.checkAccess(pos, entity.contextRef, access);
      this.entities.set(id, { ...entity, access });
      this.emit(pos, { op: 'change_access', ref: id, ...policy }, id);
    } else {
      if (
        entity.category !== 'evidence' ||
        entity.kind !== 'fulfillment_confirmation'
      )
        reject(pos, 'type.entity', '只有履约确认可声明交付关联。');
      const delivery = policy.delivery ?? undefined;
      if (delivery) {
        this.resolve(pos, delivery.requestRef, 'evidence');
        this.resolve(pos, delivery.resourceRef, 'participant');
      }
      this.entities.set(id, { ...entity, delivery });
      this.emit(pos, { op: 'change_delivery', ref: id, ...policy }, id);
    }
    return this.resolve(pos, id);
  }
  rename(pos: CommandOrigin, entity: EntityAST, label: string) {
    entity = this.resolve(pos, entity.id);
    label = label.trim();
    if (!label) reject(pos, 'type.text', '需要非空文本。');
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
    pos: CommandOrigin,
    kind: RelationshipAST['kind'],
    source: EntityAST,
    target: EntityAST,
  ) {
    source = this.resolve(pos, source.id);
    target = this.resolve(pos, target.id);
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
  requireRule(pos: CommandOrigin, ref: string) {
    const rule = this.model.rules.find(
      ({ id }) => id === ref && !this.removed.has(id),
    );
    if (!rule) reject(pos, 'rule.notFound', '找不到此规则。');
    this.resolve(pos, rule.contextRef);
    this.read(rule.id);
    return rule;
  }
  findRule(pos: CommandOrigin, context: string, label: string) {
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
    pos: CommandOrigin,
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
    if (kind === 'story' || kind === 'journey') {
      this.drafts ??= new FlowDrafts(this.model, this.reads);
      this.drafts.remove(pos, kind, ref);
    }
    this.removed.add(ref);
    this.emit(pos, { op: 'remove', kind, ref }, ref, ...impacted);
  }
  private representationParties(
    pos: CommandOrigin,
    editor: EntityAST,
    principal: EntityAST,
    role: EntityAST,
  ) {
    editor = this.resolve(pos, editor.id, 'participant');
    principal = this.resolve(pos, principal.id, 'participant');
    role = this.resolve(pos, role.id, 'role');
    if (
      editor.kind !== 'party' ||
      principal.kind !== 'party' ||
      role.kind !== 'party'
    )
      reject(pos, 'type.entity', '经办授权需要当事方和当事方角色。');
    return [editor, principal, role] as const;
  }
  revokeRepresentation(
    pos: CommandOrigin,
    editor: EntityAST,
    principal: EntityAST,
    role: EntityAST,
  ) {
    [editor, principal, role] = this.representationParties(
      pos,
      editor,
      principal,
      role,
    );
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
  declareFields(pos: CommandOrigin, entity: EntityAST, fields: AttributeAST[]) {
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
  hasPlayer(role: string) {
    for (const source of this.entities.keys())
      if (this.linked(source, 'plays_role', role)) return true;
    return false;
  }
  linked(source: string, kind: RelationshipAST['kind'], target: string) {
    return this.links.has(triple(source, kind, target));
  }
  link(
    pos: CommandOrigin,
    kind: RelationshipAST['kind'],
    source: EntityAST,
    target: EntityAST,
    outcome?: Payload<'link'>['outcome'],
  ) {
    source = this.resolve(pos, source.id);
    target = this.resolve(pos, target.id);
    if (source.id === target.id || !endpoints[kind](source, target))
      reject(
        pos,
        'relationship.endpoint',
        kind === 'plays_role' && isPartyRole(target)
          ? `请用原 Party 或 Person 担任「${target.label}」，不要把其他角色、权益资源或计算能力当作主体。`
          : `「${source.label}」不能以 ${kind} 指向「${target.label}」。`,
      );
    if (!outcome) {
      if (this.linked(source.id, kind, target.id)) return;
      this.links.add(triple(source.id, kind, target.id));
    }
    this.emit(
      pos,
      {
        op: 'link',
        kind,
        sourceRef: source.id,
        targetRef: target.id,
        ...(outcome && { outcome }),
      },
      source.id,
      target.id,
    );
  }
  represent(
    pos: CommandOrigin,
    editor: EntityAST,
    principal: EntityAST,
    role: EntityAST,
  ) {
    [editor, principal, role] = this.representationParties(
      pos,
      editor,
      principal,
      role,
    );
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

  private checkBindings(pos: CommandOrigin, bindings: RuleAST['bindings']) {
    for (const binding of Object.values(bindings))
      if ('ref' in binding) this.resolve(pos, binding.ref);
  }
  createRule(pos: CommandOrigin, rule: Payload<'rule'>['rule']) {
    if (rule.counterexamples !== undefined) this.requireFlowScope(pos);
    const owner =
      rule.kind === 'derivation'
        ? rule.target.entityRef
        : rule.trigger.subjectRef;
    this.resolve(pos, owner);
    if (rule.trigger?.requestRef) this.resolve(pos, rule.trigger.requestRef);
    this.checkBindings(pos, rule.bindings);
    // The host allocates entity UUIDs when applying the plan. Validate the rule's
    // non-reference fields now without replacing the real plan-local references.
    const entityRef = '00000000-0000-4000-8000-000000000000';
    const checked = RuleASTSchema.safeParse({
      ...rule,
      id: 'rule',
      contextRef: entityRef,
      bindings: {},
      ...(rule.kind === 'derivation'
        ? { target: { ...rule.target, entityRef } }
        : {
            trigger: {
              ...rule.trigger,
              subjectRef: entityRef,
              ...(rule.trigger.requestRef !== undefined && {
                requestRef: entityRef,
              }),
            },
          }),
    });
    if (!checked.success)
      reject(
        pos,
        'rule.invalid',
        checked.error.issues.map(({ message }) => message).join(' '),
      );

    this.emit(pos, { op: 'rule', rule }, owner);
  }
  changeRule(pos: CommandOrigin, ref: string, change: RuleAuthoringChange) {
    const rule = this.requireRule(pos, ref);
    const owner =
      rule.kind === 'derivation'
        ? rule.target.entityRef
        : rule.trigger.subjectRef;
    this.resolve(pos, owner);
    if (change.counterexamples !== undefined) this.requireFlowScope(pos);
    if (change.bindings) this.checkBindings(pos, change.bindings);
    this.emit(pos, { ...change, op: 'change_rule', ref }, ref, owner);
  }
  spawnVariation(pos: CommandOrigin, command: Payload<'spawn_variation'>) {
    this.requireFlowScope(pos);
    this.variations.push({ command, origin: pos });
  }
  invertDependency(pos: CommandOrigin, command: Payload<'invert_dependency'>) {
    this.requireFlowScope(pos);
    const { targetConfirmationRef, providerConfirmationRef, socket } = command;
    if (socket.mode === 'reuse') {
      // A journey authored below may bind the newly accepted provider output.
      this.links.add(triple(providerConfirmationRef, 'plays_role', socket.ref));
      this.emit(
        pos,
        command,
        targetConfirmationRef,
        providerConfirmationRef,
        socket.ref,
      );
    } else
      this.emit(pos, command, targetConfirmationRef, providerConfirmationRef);
  }

  private requireFlowScope(pos: CommandOrigin) {
    if (this.scope.contexts !== 'all')
      reject(
        pos,
        'scope.denied',
        '故事与装配可引用多个上下文，需要完整模型范围。',
      );
  }
  recordAssumption(
    pos: CommandOrigin,
    assumption: Payload<'assumption'>['assumption'],
  ) {
    this.requireFlowScope(pos);
    this.emit(pos, { op: 'assumption', assumption });
  }
  recordDispute(pos: CommandOrigin, dispute: Payload<'dispute'>['dispute']) {
    this.requireFlowScope(pos);
    this.emit(pos, { op: 'dispute', dispute });
  }
}
