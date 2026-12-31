import { current, isDraft } from 'immer';
import {
  assertValidDomainModel,
  isGeneratedStoryComposition,
} from '@evidence/model-core';
import {
  equalJsonData,
  isAttributeSourceReference,
  isFulfillmentRequest,
  type DomainModelDocument,
  type Story,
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
function* operations(story: Story) {
  for (const scene of story.scenes)
    for (const step of scene.steps) if (step.kind === 'operation') yield step;
}

/** Compute the full proposed transaction, even when it requires explicit consent. */
function simulate(
  input: DomainModelDocument,
  storyId: string,
  options: StoryDeleteOptions,
  validateModel: boolean,
) {
  const draft = structuredClone(isDraft(input) ? current(input) : input);
  if (!draft.stories.some((s) => s.id === storyId))
    fail('story.notFound', `Unknown story '${storyId}'`, [], {
      kind: 'story',
      reference: storyId,
    });
  const removed = new Set([storyId]),
    entities = new Set<string>(),
    blockers = new Set<string>();
  const byId = new Map(draft.entities.map((e) => [e.id, e]));
  const byStory = new Map(draft.stories.map((story) => [story.id, story]));
  const protectedAssemblies = new Set<string>();
  const include = (id: string, dependent = true) => {
    if (removed.has(id)) return;
    const owner = byStory.get(id);
    if (owner?.composition && !isGeneratedStoryComposition(input, owner)) {
      protectedAssemblies.add(id);
      return;
    }
    if (dependent) blockers.add(id);
    removed.add(id);
  };
  const optionalRecycle: string[] = [];
  // Reads consume evidence but never own it. A repeated call does not create
  // another owner: only the definition containing the operation can own it.
  const owners = new Map<string, string[]>();
  for (const story of draft.stories)
    for (const step of operations(story)) {
      if (
        step.operation.action !== 'create' ||
        byId.get(step.objectRef)?.category !== 'evidence'
      )
        continue;
      let sources = owners.get(step.objectRef);
      if (!sources) owners.set(step.objectRef, (sources = []));
      if (sources.at(-1) !== story.id) sources.push(story.id);
    }
  // A dependent can own another request or a whole contract. Close over both
  // story dependencies and structural ownership before touching any edges.
  let size: number;
  do {
    size = removed.size + entities.size;
    // Cross-story outputs require an explicit edge. The prefix of a capture
    // or a basedOn reference can instead be a local call or replay alias.
    for (const story of draft.stories)
      if (
        (story.forkedFrom && removed.has(story.forkedFrom.storyId)) ||
        story.prerequisites?.some((edge) => removed.has(edge.storyId))
      )
        include(story.id);
    for (const [id, sources] of owners)
      if (sources.every((source) => removed.has(source))) entities.add(id);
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
    for (const story of draft.stories) {
      if (removed.has(story.id)) continue;
      if (
        (story.contextRef && entities.has(story.contextRef)) ||
        (story.rootEntityRef && entities.has(story.rootEntityRef)) ||
        story.fixtures?.some((fixture) =>
          entities.has(fixture.workObjectRef),
        ) ||
        Object.values(story.inputs).some((id) => entities.has(id))
      )
        include(story.id);
      for (const step of operations(story))
        if (
          entities.has(step.objectRef) ||
          (step.contextRef && entities.has(step.contextRef)) ||
          (step.rootEntityRef && entities.has(step.rootEntityRef))
        ) {
          include(story.id);
          break;
        }
    }
  } while (size !== removed.size + entities.size);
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
      draft.stories.some(
        (story) =>
          !removed.has(story.id) &&
          story.fixtures?.some((fixture) => local.has(fixture.workObjectRef)),
      )
    )
      continue;
    optionalRecycle.push(context.id);
    if (!options.recycleDomainRefs?.includes(context.id)) continue;
    entities.add(context.id);
    for (const id of local) entities.add(id);
    for (const story of draft.stories)
      for (const step of operations(story))
        if (local.has(step.objectRef)) {
          include(story.id, false);
          break;
        }
  }
  const rebind: string[] = [];
  const lost = (ref: string) =>
    ref.includes('#') && removed.has(ref.split('#')[0]!);
  for (const source of draft.stories) {
    const composition = source.composition;
    if (!composition || removed.has(source.id)) continue;
    const prerequisites = composition.prerequisites?.filter(
      (id) => !removed.has(id),
    );
    const roleBindings = composition.roleBindings?.filter((binding) => {
      if (removed.has(binding.providerStoryId) || lost(binding.slotStepRef))
        return false;
      const owner = binding.slotStepRef.includes('#')
        ? binding.slotStepRef.split('#', 1)[0]!
        : composition.rootStoryRef;
      return !Object.values(binding.inputBindings).some(
        (ref) =>
          lost(ref) &&
          !byStory
            .get(owner)
            ?.prerequisites?.some(
              (edge) => edge.alias && ref.startsWith(`${edge.alias}#`),
            ),
      );
    });
    const prerequisiteBindings = composition.prerequisiteBindings?.filter(
      (b) =>
        !(b.providerStoryId && removed.has(b.providerStoryId)) &&
        !lost(b.targetRef),
    );
    const lostRoot = removed.has(composition.rootStoryRef);
    const lostPrerequisite =
      prerequisites?.length !== composition.prerequisites?.length;
    if (
      !lostRoot &&
      !lostPrerequisite &&
      roleBindings?.length === composition.roleBindings?.length &&
      prerequisiteBindings?.length === composition.prerequisiteBindings?.length
    )
      continue;
    if (!isGeneratedStoryComposition(input, source)) {
      protectedAssemblies.add(source.id);
    } else if (lostRoot || options.deleteCompositions) {
      removed.add(source.id);
    } else {
      if (lostPrerequisite) {
        // Remove just the disconnected calls and their input slots. Surviving
        // aliases remain stable for reviews and history.
        source.scenes = source.scenes.filter((scene) => {
          const call = scene.steps[0];
          if (call?.kind !== 'reference' || !removed.has(call.storyRef))
            return true;
          for (const ref of Object.values(call.bindings))
            if (ref.startsWith('input.')) delete source.inputs[ref.slice(6)];
          return false;
        });
        composition.prerequisites = prerequisites;
      }
      composition.status = 'NEEDS_REBIND';
      if (roleBindings) composition.roleBindings = roleBindings;
      if (prerequisiteBindings)
        composition.prerequisiteBindings = prerequisiteBindings;
      rebind.push(source.id);
    }
  }
  for (const story of draft.stories)
    if (
      story.prerequisites?.some(
        (p) => removed.has(p.storyId) || rebind.includes(p.storyId),
      )
    )
      include(story.id);
  draft.stories = draft.stories.filter((s) => !removed.has(s.id));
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
      !entityReferences(survivors(), role.id, draft).some(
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
  const refs = [...entities].flatMap((id) =>
    entityReferences(survivors(), id, draft),
  );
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
  for (const s of draft.stories)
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
  if (protectedAssemblies.size) {
    validationError = `请先更新以下组合故事中的引用：${[...protectedAssemblies].join('、')}`;
    blockers.add(validationError);
  } else {
    try {
      saveCatalog(draft, draft.stories);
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
  for (const key of Object.keys(draft) as (keyof DomainModelDocument)[])
    if (!equalJsonData(model[key], draft[key]))
      Object.assign(model, { [key]: draft[key] });
}
