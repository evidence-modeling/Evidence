import type { FlowRenameCommit, FlowRenameRequest } from './inputSchemas.js';
import { current, produce } from 'immer';
import {
  assertValidDomainModel,
  isGeneratedStoryComposition,
  storyTarget,
} from '@evidence/model-core';
import {
  canonicalStepRef,
  digestCanonicalJson,
  escapeJsonPointerSegment,
  type DomainModelDocument,
  type Story,
} from '@evidence/schema';
import { ModelMutationError } from '../mutations/errors.js';
import { readCatalog, saveCatalog } from '../mutations/authoredCatalog.js';

export interface FlowRenameChange {
  readonly path: string;
  readonly before: string;
  readonly after: string;
}

function revisionOf(document: DomainModelDocument, rename: FlowRenameRequest) {
  // A content-addressed preview is bound to both the exact baseline and the
  // requested target and destination; it can never confirm a different rename.
  return digestCanonicalJson({ document, rename });
}

function implicitUsers(
  stories: readonly Story[],
  sourceId: string,
  composition?: Story['composition'],
) {
  const overrides = new Map(
    composition?.prerequisiteBindings?.map(({ targetRef, providerStoryId }) => [
      canonicalStepRef(composition.rootStoryRef, targetRef),
      providerStoryId,
    ]),
  );
  const dependents = new Map<string, string[]>();
  const users = new Set([sourceId]);
  function link(dependency: string, dependent: string) {
    const list = dependents.get(dependency);
    if (list) list.push(dependent);
    else dependents.set(dependency, [dependent]);
  }
  for (const story of stories) {
    if (story.forkedFrom) link(story.forkedFrom.storyId, story.id);
    for (const { storyId, alias } of story.prerequisites ?? []) {
      if (alias) continue; // An explicit alias owns an independent namespace.
      const provider = overrides.get(canonicalStepRef(story.id, storyId));
      if (provider && provider !== storyId) {
        // A journey can substitute another provider while retaining the
        // authored prerequisite's name as the synthetic instance prefix.
        if (storyId === sourceId) users.add(story.id);
        continue;
      }
      link(storyId, story.id);
    }
  }
  for (const id of users)
    for (const dependent of dependents.get(id) ?? []) users.add(dependent);
  return users;
}

function migrate(draft: DomainModelDocument, rename: FlowRenameRequest) {
  const { id } = rename.source;
  const stories = readCatalog(draft);
  const index = stories.findIndex((s) => s.id === id);
  const source = stories[index];
  if (!source)
    throw new ModelMutationError(
      'flowRename.sourceNotFound',
      `找不到故事「${id}」，请核对 ID。`,
      [],
      { kind: 'flow', reference: id, path: ['rename', 'source', 'id'] },
    );
  const newValue = rename.mode === 'id' ? rename.newId : rename.newTitle;
  const field = rename.mode === 'id' ? 'id' : 'title';
  if (source[field] === newValue)
    throw new ModelMutationError('flowRename.unchanged', '新名称与原值相同。');

  const changes: FlowRenameChange[] = [];
  const apply: (() => void)[] = [];
  const resolveOccurrences: ((model: DomainModelDocument) => void)[] = [];
  function change<K extends PropertyKey>(
    object: { [P in K]?: string },
    field: K,
    path: readonly (string | number)[],
    after: string,
  ) {
    const before = object[field];
    if (before === undefined || before === after) return;
    const pointer = [...path, String(field)]
      .map((segment) => escapeJsonPointerSegment(String(segment)))
      .join('/');
    changes.push({ path: `/${pointer}`, before, after });
    apply.push(() => {
      object[field] = after;
    });
  }
  change(source, field, ['stories', index], newValue);

  // Resolve all names against the original graph before applying any writes.
  function commitMigration() {
    for (const write of apply) write();
    saveCatalog(draft, stories);
    if (resolveOccurrences.length) {
      const model = current(draft);
      const offset = apply.length;
      for (const resolve of resolveOccurrences) resolve(model);
      for (const applyLink of apply.slice(offset)) applyLink();
    }
    return changes;
  }
  if (rename.mode === 'title') {
    // As in EML Change, only an implicit heading follows the story title.
    const [first] = source.scenes;
    if (
      source.scenes.length === 1 &&
      first?.id === 'main' &&
      first.title === source.title &&
      first.steps.every((s) => s.kind === 'operation')
    )
      change(first, 'title', ['stories', index, 'scenes', 0], newValue);
    for (const [i, story] of stories.entries()) {
      if (!story.composition || !isGeneratedStoryComposition(draft, story))
        continue;
      for (const [j, scene] of story.scenes.entries())
        if (
          scene.steps.some((s) => s.kind === 'reference' && s.storyRef === id)
        )
          change(scene, 'title', ['stories', i, 'scenes', j], newValue);
    }
    return commitMigration();
  }

  const newId = rename.newId;
  const occupied = [
    draft.entities,
    draft.relationships,
    draft.rules,
    draft.stories,
    draft.assumptions,
    draft.disputes,
  ].some((records) => records?.some((item) => item.id === newId));
  if (occupied)
    throw new ModelMutationError(
      'flowRename.idTaken',
      `目标 ID「${newId}」已被模型中的对象使用。`,
    );

  const refPrefix = `${id}#`;
  function direct<K extends PropertyKey>(
    object: { [P in K]?: string },
    field: K,
    path: readonly (string | number)[],
  ) {
    if (object[field] === id) change(object, field, path, newId);
  }
  function qualified<K extends PropertyKey>(
    object: { [P in K]?: string },
    field: K,
    path: readonly (string | number)[],
  ) {
    const before = object[field];
    if (before?.startsWith(refPrefix))
      change(object, field, path, `${newId}${before.slice(id.length)}`);
  }
  function dependencyList(
    list: string[] | undefined,
    path: readonly (string | number)[],
  ) {
    for (const [i] of (list ?? []).entries()) qualified(list!, i, path);
  }

  const referenceUsers = implicitUsers(stories, id);
  for (const [i, story] of stories.entries()) {
    const path = ['stories', i];
    for (const [j, edge] of (story.prerequisites ?? []).entries())
      direct(edge, 'storyId', [...path, 'prerequisites', j]);
    if (story.forkedFrom)
      direct(story.forkedFrom, 'storyId', [...path, 'forkedFrom']);
    for (const [j, tag] of (story.tags ?? []).entries())
      if (tag === `variation:${id}`)
        change(story.tags!, j, [...path, 'tags'], `variation:${newId}`);
    const rewrite = referenceUsers.has(story.id);
    if (rewrite)
      for (const [j, fixture] of (story.fixtures ?? []).entries()) {
        const fixturePath = [...path, 'fixtures', j];
        dependencyList(fixture.dependsOn, [...fixturePath, 'dependsOn']);
        for (const [key, parameter] of Object.entries(
          fixture.pathParameters ?? {},
        ))
          qualified(parameter, 'stepRef', [
            ...fixturePath,
            'pathParameters',
            key,
          ]);
      }
    let shadowed = false;
    for (const [j, scene] of story.scenes.entries())
      for (const [k, step] of scene.steps.entries()) {
        const stepPath = [...path, 'scenes', j, 'steps', k];
        if (step.kind === 'reference') {
          direct(step, 'storyRef', stepPath);
          if (rewrite && !shadowed)
            for (const key of Object.keys(step.bindings))
              qualified(step.bindings, key, [...stepPath, 'bindings']);
          // A call alias is local, even when spelled like the renamed story.
          if (step.id === id) shadowed = true;
        } else if (step.kind === 'operation' && rewrite && !shadowed) {
          if ('parentRef' in step) qualified(step, 'parentRef', stepPath);
          if ('targetRef' in step) qualified(step, 'targetRef', stepPath);
          if ('entitlementRef' in step)
            qualified(step, 'entitlementRef', stepPath);
          if ('uses' in step)
            for (const key of Object.keys(step.uses ?? {}))
              qualified(step.uses!, key, [...stepPath, 'uses']);
          if ('basedOn' in step)
            dependencyList(step.basedOn, [...stepPath, 'basedOn']);
          if ('pathParameters' in step)
            for (const [key, parameter] of Object.entries(
              step.pathParameters ?? {},
            ))
              qualified(parameter, 'stepRef', [
                ...stepPath,
                'pathParameters',
                key,
              ]);
        }
      }
  }
  const storyById = new Map(stories.map((story) => [story.id, story]));
  const compositionUsers = new Map<string, Set<string>>();
  function usersIn(owner: Story | undefined) {
    if (!owner?.composition) return referenceUsers;
    let users = compositionUsers.get(owner.id);
    if (!users) {
      users = implicitUsers(stories, id, owner.composition);
      compositionUsers.set(owner.id, users);
    }
    return users;
  }
  const before = current(draft);
  function occurrence<K extends 'stepId' | 'atStepId'>(
    target: { storyId: string } & { [P in K]?: string },
    key: K,
    path: readonly (string | number)[],
  ) {
    const ref = target[key];
    direct(target, 'storyId', path);
    if (!ref?.includes('#')) return;
    const resolved = storyTarget(before, target.storyId, ref);
    if (!resolved) return;
    const root = ref === resolved.instanceId && resolved.rootId === id;
    const frames = resolved.issue?.callStack;
    if (
      !root &&
      resolved.storyId !== id &&
      !frames?.some((frame) => frame.parentStoryId === id) &&
      !ref.startsWith(refPrefix)
    )
      return;
    // Preserve the exact spelling of call aliases. The enclosing root of an
    // instance ID is independent of the called operation's owner.
    resolveOccurrences.push((model) => {
      const owner = resolved.storyId === id ? newId : resolved.storyId;
      const matches = (candidate: string) => {
        const row = storyTarget(model, target.storyId, candidate);
        return row?.storyId === owner && row.stepId === resolved.stepId;
      };
      const next = root ? newId + ref.slice(id.length) : ref;
      if (matches(next)) {
        change(target, key, path, next);
        return;
      }
      const parts = next.split('/');
      // A delegated receipt belongs to the provider, but each /@slot/ is
      // scoped to its parent instance. Slot aliases never name a story.
      let frame = 0;
      for (let i = 1; i < parts.length; i++) {
        if (!parts[i]!.startsWith('@')) continue;
        if (frames?.[frame]?.parentStoryId === id && parts[i - 1] === id)
          parts[i - 1] = newId;
        frame++;
      }
      const tail = parts.at(-1)!;
      if (tail.startsWith(refPrefix))
        parts[parts.length - 1] = newId + tail.slice(id.length);
      const qualified = parts.join('/');
      if (matches(qualified)) change(target, key, path, qualified);
    });
  }
  {
    for (const [i, { targetRefs }] of (draft.assumptions ?? []).entries())
      for (const [j, target] of targetRefs.entries())
        occurrence(target, 'stepId', ['assumptions', i, 'targetRefs', j]);
    for (const [i, dispute] of (draft.disputes ?? []).entries()) {
      if (dispute.fieldTarget)
        occurrence(dispute.fieldTarget.targetStepRef, 'stepId', [
          'disputes',
          i,
          'fieldTarget',
          'targetStepRef',
        ]);
      for (const [j, { stepRef }] of dispute.evidenceChain.entries())
        occurrence(stepRef, 'stepId', [
          'disputes',
          i,
          'evidenceChain',
          j,
          'stepRef',
        ]);
    }
  }

  for (const [i, business] of stories.entries()) {
    const assembly = business.composition;
    if (!assembly) continue;
    const path = ['stories', i, 'composition'];
    if (assembly.prerequisites) {
      for (const [j] of assembly.prerequisites.entries())
        direct(assembly.prerequisites, j, [...path, 'prerequisites']);
    }
    direct(assembly, 'rootStoryRef', path);
    for (const [j, binding] of (
      assembly.prerequisiteBindings ?? []
    ).entries()) {
      const bindingPath = [...path, 'prerequisiteBindings', j];
      direct(binding, 'providerStoryId', bindingPath);
      // The prefix names the owning story; the key names its prerequisite
      // (an implicitly named edge changes, an explicit alias does not).
      const separator = binding.targetRef.indexOf('#');
      const owner =
        separator < 0
          ? assembly.rootStoryRef
          : binding.targetRef.slice(0, separator);
      const key = binding.targetRef.slice(separator + 1);
      const nextKey =
        key === id &&
        storyById
          .get(owner)
          ?.prerequisites?.some((edge) => !edge.alias && edge.storyId === id)
          ? newId
          : key;
      const targetRef =
        separator < 0 ? nextKey : `${owner === id ? newId : owner}#${nextKey}`;
      change(binding, 'targetRef', bindingPath, targetRef);
    }
    for (const [j, binding] of (assembly.roleBindings ?? []).entries()) {
      const bindingPath = [...path, 'roleBindings', j];
      const slotOwner = binding.slotStepRef.includes('#')
        ? binding.slotStepRef.split('#', 1)[0]!
        : assembly.rootStoryRef;
      direct(binding, 'providerStoryId', bindingPath);
      qualified(binding, 'slotStepRef', bindingPath);
      for (const [key, ref] of Object.entries(binding.inputBindings ?? {}))
        if (ref.startsWith(refPrefix) && usersIn(business).has(slotOwner))
          qualified(binding.inputBindings, key, [
            ...bindingPath,
            'inputBindings',
          ]);
    }
  }

  for (const [i, rule] of draft.rules.entries()) {
    for (const [j, example] of (rule.counterexamples ?? []).entries()) {
      const path = ['rules', i, 'counterexamples', j];
      occurrence(example, 'atStepId', path);
      if (!example.basedOn?.some((ref) => ref.startsWith(refPrefix))) continue;
      const owner = storyById.get(example.storyId);
      const row = storyTarget(before, example.storyId, example.atStepId);
      if (row && usersIn(owner).has(row.storyId))
        dependencyList(example.basedOn, [...path, 'basedOn']);
    }
  }
  return commitMigration();
}

export function previewFlowRename(
  document: DomainModelDocument,
  rename: FlowRenameRequest,
) {
  let changes!: FlowRenameChange[];
  const migrated = produce(document, (draft) => {
    changes = migrate(draft, rename);
  });
  assertValidDomainModel(migrated);
  return {
    rename,
    previewRevision: revisionOf(document, rename),
    changes,
    ...(rename.mode === 'id' && {
      externalReferenceWarning:
        '只迁移此模型内的引用。外部链接、脚本、集成和历史产物若仍使用旧 ID，必须自行更新。',
    }),
  };
}

export function renameFlow(
  draft: DomainModelDocument,
  { rename, previewRevision }: FlowRenameCommit,
) {
  // Check against the host's draft, not any client-supplied model or patches.
  if (revisionOf(current(draft), rename) !== previewRevision)
    throw new ModelMutationError(
      'flowRename.stalePreview',
      '模型或重命名目标已变化。请重新预览影响并确认。',
    );
  return { createdIds: [], renameChanges: migrate(draft, rename) };
}
