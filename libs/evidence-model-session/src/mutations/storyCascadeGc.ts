import { current, isDraft } from 'immer';
import {
  assertValidDomainModel,
  isGeneratedStoryComposition,
  storyCatalog,
  storyCompositions,
  upsertStoryComposition,
} from '@evidence/model-core';
import {
  equalJsonData,
  isAttributeSourceReference,
  isFulfillmentRequest,
  type DomainModelDocument,
  type DomainStoryAST,
} from '@evidence/schema';
import { deleteEntitiesMutator, entityReferences } from './entityMutations.js';
import { deleteRuleMutator } from './ruleMutations.js';
import { fail } from './guards.js';
import {
  needsCatalogDeletion,
  readCatalog,
  saveCatalog,
} from './authoredCatalog.js';
import { storyUsers } from '../session/storySnapshot.js';

export interface StoryDeleteImpact {
  storyId: string;
  removedIds: string[];
  entityIds: string[];
  hardBlockers: string[];
  autoRecycle: string[];
  optionalRecycle: string[];
  rebind: string[];
  validationError: string | undefined;
}
export interface StoryDeleteOptions {
  cascade?: boolean;
  recycleDomainRefs?: string[];
  deleteCompositions?: boolean;
}
const objects = (story: DomainStoryAST) =>
  [...story.steps, ...(story.fixtures ?? [])].map((s) => s.workObjectRef);
function dependsOn(story: DomainStoryAST, removed: Set<string>) {
  if (
    (story.forkedFrom && removed.has(story.forkedFrom.storyId)) ||
    story.prerequisites?.some((p) => removed.has(p.storyId))
  )
    return true;
  return [...story.steps, ...(story.fixtures ?? [])].some((step) =>
    [
      ...('basedOn' in step ? step.basedOn : (step.dependsOn ?? [])),
      ...Object.values(step.pathParameters ?? {}).map((p) => p.stepRef),
    ].some((ref) => {
      const separator = ref.indexOf('#');
      if (separator < 0) return false;
      const prefix = ref.slice(0, separator);
      return (
        removed.has(prefix) &&
        !story.prerequisites?.some((edge) => edge.alias === prefix)
      );
    }),
  );
}

/** Compute the full proposed transaction, even when it requires explicit consent. */
function simulate(
  input: DomainModelDocument,
  storyId: string,
  options: StoryDeleteOptions,
  validateModel: boolean,
) {
  if (input.storyCatalog?.generated.includes(storyId))
    fail('operator.rejected', `「${storyId}」是生成的步骤组，请修改原故事。`);
  const draft = structuredClone(isDraft(input) ? current(input) : input);
  const stories = [
    ...draft.stories,
    ...draft.readStories,
    ...(draft.domainStories ?? []),
  ];
  if (!stories.some((s) => s.id === storyId))
    fail('story.notFound', `Unknown story '${storyId}'`, [], {
      kind: 'story',
      reference: storyId,
    });
  const removed = new Set([storyId]),
    entities = new Set<string>(),
    blockers = new Set<string>();
  const byId = new Map(draft.entities.map((e) => [e.id, e]));
  const include = (id: string, dependent = true) => {
    if (!removed.has(id) && dependent) blockers.add(id);
    removed.add(id);
  };
  const optionalRecycle: string[] = [];
  // A dependent can own another request or a whole contract. Close over both
  // story dependencies and structural ownership before touching any edges.
  let size: number;
  do {
    size = removed.size + entities.size;
    for (const s of draft.stories) if (dependsOn(s, removed)) include(s.id);
    const live = new Set(
      draft.stories.filter((s) => !removed.has(s.id)).flatMap(objects),
    );
    for (const s of draft.stories.filter((s) => removed.has(s.id)))
      for (const id of objects(s)) {
        const entity = byId.get(id);
        if (!live.has(id) && entity?.category === 'evidence') entities.add(id);
      }
    for (const id of entities) {
      const e = byId.get(id);
      if (e?.category === 'evidence' && e.kind === 'contract') {
        entities.add(e.contextRef);
        for (const child of draft.entities)
          if ('contextRef' in child && child.contextRef === e.contextRef) {
            if (child.category === 'evidence' && !entities.has(child.id))
              blockers.add(child.id);
            entities.add(child.id);
          }
      }
      if (e && isFulfillmentRequest(e))
        for (const edge of draft.relationships) {
          if (
            edge.kind !== 'references' ||
            edge.targetRef !== id ||
            entities.has(edge.sourceRef)
          )
            continue;
          const source = byId.get(edge.sourceRef);
          if (
            source?.category === 'evidence' &&
            (source.kind === 'fulfillment_confirmation' ||
              edge.flowKind === 'breach_compensation' ||
              edge.flowKind === 'escalation' ||
              edge.flowKind === 'automatic_expiry')
          ) {
            blockers.add(source.id);
            entities.add(source.id);
          }
        }
    }
    for (const s of draft.stories)
      if (
        entities.has(s.primaryContextRef) ||
        objects(s).some((id) => entities.has(id)) ||
        s.inputs?.some((i) => entities.has(i.entityRef))
      )
        include(s.id);
    for (const s of draft.readStories)
      if (
        s.prerequisites?.some((p) => removed.has(p.storyId)) ||
        entities.has(s.primaryContextRef) ||
        s.steps.some((step) => entities.has(step.targetEntityRef))
      )
        include(s.id);
  } while (size !== removed.size + entities.size);
  draft.stories = draft.stories.filter((s) => !removed.has(s.id));
  for (const context of draft.entities) {
    if (context.category !== 'context' || context.kind !== 'domain') continue;
    const local = new Set(
      draft.entities
        .filter((e) => 'contextRef' in e && e.contextRef === context.id)
        .map((e) => e.id),
    );
    const consumers = draft.relationships
      .filter((edge) => local.has(edge.sourceRef) !== local.has(edge.targetRef))
      .map((edge) =>
        local.has(edge.sourceRef) ? edge.targetRef : edge.sourceRef,
      );
    if (
      !consumers.some((id) => entities.has(id)) ||
      consumers.some((id) => !entities.has(id)) ||
      draft.stories.some((s) => objects(s).some((id) => local.has(id)))
    )
      continue;
    optionalRecycle.push(context.id);
    if (!options.recycleDomainRefs?.includes(context.id)) continue;
    entities.add(context.id);
    for (const id of local) entities.add(id);
    for (const story of draft.domainStories ?? [])
      if (story.contextRef === context.id) include(story.id, false);
  }
  const rebind: string[] = [];
  const protectedAssemblies: string[] = [];
  const lost = (ref: string) =>
    ref.includes('#') && removed.has(ref.split('#')[0]!);
  for (const plan of storyCompositions(draft)) {
    const source = draft.storyCatalog?.sources.find((s) => s.id === plan.id);
    const composition = source?.composition;
    const prerequisites = plan.prerequisites?.filter((id) => !removed.has(id));
    const roleBindings = (
      composition?.roleBindings ?? plan.roleBindings
    ).filter(
      (b) =>
        !removed.has(b.providerStoryId) &&
        !lost(b.slotStepRef) &&
        !Object.values(b.inputBindings).some(lost),
    );
    const prerequisiteBindings = (
      composition?.prerequisiteBindings ?? plan.prerequisiteBindings
    ).filter(
      (b) =>
        !(b.providerStoryId && removed.has(b.providerStoryId)) &&
        !lost(b.targetRef),
    );
    const lostRoot = removed.has(plan.rootStoryId);
    if (
      !lostRoot &&
      prerequisites?.length === plan.prerequisites?.length &&
      roleBindings.length === plan.roleBindings.length &&
      prerequisiteBindings.length === plan.prerequisiteBindings.length
    )
      continue;
    // Compare against the original systems before their scenes disappear.
    const owner = draft.businessStories!.find(({ id }) => id === plan.id)!;
    if (!isGeneratedStoryComposition(input, owner)) {
      protectedAssemblies.push(plan.id);
    } else if (lostRoot || options.deleteCompositions) {
      removed.add(plan.id);
    } else {
      if (source && composition) {
        composition.status = 'NEEDS_REBIND';
        if (composition.roleBindings) composition.roleBindings = roleBindings;
        if (composition.prerequisiteBindings)
          composition.prerequisiteBindings = prerequisiteBindings;
        if (prerequisites?.length !== plan.prerequisites?.length) {
          composition.prerequisites = prerequisites;
          // Only generated presentations own numbered prerequisite calls and inputs.
          const presentation = { ...draft, businessStories: [] };
          upsertStoryComposition(presentation, { ...plan, prerequisites });
          const [generated] = storyCatalog({
            businessStories: presentation.businessStories,
            domainStories: [],
            fulfillmentStories: [],
          });
          source.scenes = generated!.scenes;
          source.inputs = generated!.inputs;
        }
      } else {
        upsertStoryComposition(draft, {
          ...plan,
          prerequisites,
          roleBindings,
          prerequisiteBindings,
          status: 'NEEDS_REBIND',
        });
      }
      rebind.push(plan.id);
    }
  }
  if (draft.businessStories) {
    draft.businessStories = draft.businessStories.filter(
      (s) => !removed.has(s.id),
    );
    if (!draft.businessStories.length) delete draft.businessStories;
  }
  if (draft.domainStories)
    draft.domainStories = draft.domainStories.filter((s) => !removed.has(s.id));
  draft.readStories = draft.readStories.filter((s) => {
    if (
      s.prerequisites?.some(
        (p) => removed.has(p.storyId) || rebind.includes(p.storyId),
      ) ||
      s.steps.some((step) => entities.has(step.targetEntityRef))
    )
      include(s.id);
    return !removed.has(s.id);
  });
  for (const rule of draft.rules)
    if (rule.counterexamples)
      rule.counterexamples = rule.counterexamples.filter(
        (ex) => !removed.has(ex.storyId) && !rebind.includes(ex.storyId),
      );
  draft.manifest.entryContextRefs = draft.manifest.entryContextRefs.filter(
    (id) => !entities.has(id),
  );
  const survivors = () => ({
    ...draft,
    entities: draft.entities.filter((e) => !entities.has(e.id)),
  });
  const touched = new Set(
    draft.entities
      .filter((e) => entities.has(e.id) && 'contextRef' in e)
      .map((e) => ('contextRef' in e ? e.contextRef : undefined)),
  );
  for (const role of draft.entities)
    if (
      role.category === 'role' &&
      touched.has(role.contextRef) &&
      !entities.has(role.id) &&
      !entityReferences(survivors(), role.id).some(
        (r) =>
          !r.removable ||
          draft.relationships.some(
            (edge) =>
              edge.id === r.id &&
              edge.kind !== 'plays_role' &&
              !entities.has(edge.sourceRef) &&
              !entities.has(edge.targetRef),
          ),
      )
    )
      entities.add(role.id);
  const refs = [...entities].flatMap((id) => entityReferences(survivors(), id));
  const recycled = new Set([
    ...entities,
    ...refs.filter((r) => r.removable).map((r) => r.id),
  ]);
  for (const ref of refs) {
    if (ref.removable || recycled.has(ref.id)) continue;
    if (draft.rules.some((rule) => rule.id === ref.id)) {
      blockers.add(ref.description);
      if (!draft.stories.some((s) => s.forkedFrom?.triggerRuleRef === ref.id)) {
        deleteRuleMutator(draft, ref.id, { cascade: true });
        recycled.add(ref.id);
      }
    }
  }
  for (const e of survivors().entities)
    for (const a of e.attributes ?? [])
      if (
        isAttributeSourceReference(a.source) &&
        entities.has(a.source.entityRef)
      ) {
        blockers.add(`${e.label}.${a.name}`);
        delete a.source;
      }
  if (draft.assumptions)
    draft.assumptions = draft.assumptions.filter((a) => {
      a.targetRefs = a.targetRefs.filter(
        (t) =>
          !removed.has(t.storyId) &&
          !t.entityIds?.some((id) => entities.has(id)) &&
          !t.ruleIds?.some((id) => recycled.has(id)),
      );
      if (!a.targetRefs.length) recycled.add(a.id);
      return a.targetRefs.length > 0;
    });
  for (const s of draft.storyCatalog?.sources ?? draft.stories)
    if (s.assumptionRefs)
      s.assumptionRefs = s.assumptionRefs.filter((id) => !recycled.has(id));
  if (draft.disputes)
    draft.disputes = draft.disputes.filter((d) => {
      if (
        (d.fieldTarget && removed.has(d.fieldTarget.targetStepRef.storyId)) ||
        d.evidenceChain.some((e) => removed.has(e.stepRef.storyId))
      ) {
        recycled.add(d.id);
        return false;
      }
      return true;
    });
  let validationError: string | undefined;
  if (protectedAssemblies.length) {
    validationError = `请先修改故事的装配：${protectedAssemblies.join('、')}`;
    blockers.add(validationError);
  } else {
    try {
      if (draft.storyCatalog)
        saveCatalog(
          draft,
          draft.storyCatalog.sources.filter((s) => !removed.has(s.id)),
        );
      deleteEntitiesMutator(draft, [...entities], { cascade: true });
      if (validateModel) assertValidDomainModel(draft);
    } catch (error) {
      validationError = error instanceof Error ? error.message : String(error);
      blockers.add(validationError);
    }
  }
  return {
    draft,
    impact: {
      storyId,
      removedIds: [...removed],
      entityIds: [...entities],
      hardBlockers: [...blockers],
      autoRecycle: [...recycled],
      optionalRecycle,
      rebind,
      validationError,
    },
  };
}
export function analyzeStoryDeleteImpact(
  model: DomainModelDocument,
  id: string,
  options: StoryDeleteOptions = {},
): StoryDeleteImpact {
  if (!needsCatalogDeletion(model, id))
    return simulate(model, id, options, true).impact;
  const stories = readCatalog(model);
  const index = stories.findIndex((s) => s.id === id);
  if (index < 0) fail('story.notFound', `找不到原故事「${id}」。`);
  const users = storyUsers(model, [id]);
  users.delete(id);
  let validationError: string | undefined;
  if (users.size)
    validationError = `请先修改引用「${id}」的故事：${[...users].join('、')}`;
  else {
    const candidate = { ...model };
    stories.splice(index, 1);
    try {
      saveCatalog(candidate, stories);
      assertValidDomainModel(candidate);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      validationError = error.message;
      users.add(validationError);
    }
  }
  return {
    storyId: id,
    removedIds: [id],
    entityIds: [],
    hardBlockers: [...users],
    autoRecycle: [],
    optionalRecycle: [],
    rebind: [],
    validationError,
  };
}
export function deleteStoryWithCascadeMutator(
  model: DomainModelDocument,
  id: string,
  options: StoryDeleteOptions = {},
) {
  // Whole-model validation belongs to the transaction, not an individual deletion.
  const { draft, impact } = simulate(model, id, options, false);
  if (
    impact.validationError ||
    (impact.hardBlockers.length && !options.cascade)
  )
    fail(
      'operator.rejected',
      `无法删除故事 ${id}，请核对依赖 ${impact.hardBlockers.join('、')}`,
    );
  if (!draft.businessStories && model.businessStories)
    delete model.businessStories;
  if (!draft.domainStories && model.domainStories) delete model.domainStories;
  for (const key of Object.keys(draft) as (keyof DomainModelDocument)[])
    if (!equalJsonData(model[key], draft[key]))
      Object.assign(model, { [key]: draft[key] });
}
