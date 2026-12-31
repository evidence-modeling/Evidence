import type { FlowRenameCommit, FlowRenameRequest } from './inputSchemas.js';
import { current, produce } from 'immer';
import {
  assertValidDomainModel,
  isGeneratedStoryComposition,
  resolveJourneyLineage,
  storyCompositions,
} from '@evidence/model-core';
import {
  canonicalStepRef,
  digestCanonicalJson,
  escapeJsonPointerSegment,
  type DomainJourneyAST,
  type DomainModelDocument,
} from '@evidence/schema';
import { ModelMutationError } from '../mutations/errors.js';
import { refreshCallers } from '../mutations/authoredCatalog.js';

const sources = {
  story: 'stories',
  journey: 'businessStories',
  domain_story: 'domainStories',
  read_story: 'readStories',
} as const;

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
  document: DomainModelDocument,
  sourceId: string,
  journey?: DomainJourneyAST,
) {
  const overrides = new Map(
    journey?.prerequisiteBindings?.map(({ targetRef, providerStoryId }) => [
      canonicalStepRef(journey.rootStoryId, targetRef),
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
  const systems = journey
    ? document.stories
    : [
        ...document.stories,
        ...(document.domainStories ?? []),
        ...document.readStories.filter(
          ({ fulfillmentStoryRef }) => !fulfillmentStoryRef,
        ),
      ];
  for (const story of systems) {
    if ('forkedFrom' in story && story.forkedFrom)
      link(story.forkedFrom.storyId, story.id);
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
  const { kind: requestedKind, id } = rename.source;
  if (draft.storyLayout?.generated.includes(id))
    throw new ModelMutationError(
      'flowRename.generatedSource',
      '请重命名原故事，而不是生成的步骤组。',
    );
  const kind =
    requestedKind !== 'story'
      ? requestedKind
      : draft.businessStories?.some((s) => s.id === id)
        ? 'journey'
        : draft.domainStories?.some((s) => s.id === id)
          ? 'domain_story'
          : draft.readStories.some((s) => s.id === id && !s.fulfillmentStoryRef)
            ? 'read_story'
            : 'story';
  const collection = sources[kind];
  const items = draft[collection] ?? [];
  const index = items.findIndex((item) => item.id === id);
  const source = items[index];
  if (
    !source ||
    (requestedKind === 'journey' &&
      source.type === 'business_story' &&
      !source.assembly)
  )
    throw new ModelMutationError(
      'flowRename.sourceNotFound',
      `找不到${requestedKind === 'journey' ? '旅程' : '故事'}「${id}」，请核对 ID。`,
      [],
      { kind: 'flow', reference: id, path: ['rename', 'source', 'id'] },
    );
  if (source.type === 'read_story' && source.fulfillmentStoryRef)
    throw new ModelMutationError(
      'flowRename.generatedSource',
      '查阅步骤不能单独重命名，请重命名所属故事。',
    );
  const newValue = rename.mode === 'id' ? rename.newId : rename.newTitle;
  const field = rename.mode === 'id' ? 'id' : 'title';
  if (source[field] === newValue)
    throw new ModelMutationError('flowRename.unchanged', '新名称与原值相同。');

  const changes: FlowRenameChange[] = [];
  const apply: (() => void)[] = [];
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
  change(source, field, [collection, index], newValue);
  for (const [i, original] of (draft.storyLayout?.sources ?? []).entries())
    if (original.id === id)
      change(original, field, ['storyLayout', 'sources', i], newValue);

  function commitMigration() {
    for (const write of apply) write();
    refreshCallers(draft);
  }
  if (kind === 'story') {
    for (const [i, read] of draft.readStories.entries())
      if (read.fulfillmentStoryRef === id)
        change(read, field, ['readStories', i], newValue);
  }
  if (rename.mode === 'title') {
    if (kind !== 'journey') {
      for (const [i, business] of (draft.businessStories ?? []).entries()) {
        if (!isGeneratedStoryComposition(draft, business)) continue;
        for (const [j, scene] of business.scenes.entries())
          if (scene.kind !== 'narrative' && scene.storyRef === id)
            change(
              scene,
              'title',
              ['businessStories', i, 'scenes', j],
              newValue,
            );
      }
    }
    commitMigration();
    return changes;
  }

  const newId = rename.newId;
  const occupied = [
    draft.entities,
    draft.relationships,
    draft.rules,
    draft.stories,
    draft.domainStories,
    draft.businessStories,
    draft.readStories,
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

  if (kind !== 'journey') {
    const sceneKind =
      kind === 'domain_story' ||
      (source.type === 'read_story' && source.rootEntityRef)
        ? 'domain'
        : 'fulfillment';
    for (const [i, business] of (draft.businessStories ?? []).entries())
      for (const [j, scene] of business.scenes.entries())
        if (scene.kind === sceneKind)
          direct(scene, 'storyRef', ['businessStories', i, 'scenes', j]);
  }

  const referenceUsers = implicitUsers(draft, id);
  for (const [i, story] of (draft.storyLayout?.sources ?? []).entries()) {
    const path = ['storyLayout', 'sources', i];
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
          if (story.id === id && !shadowed)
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
  const storyUsers = kind === 'story' ? referenceUsers : undefined;
  const storyById = new Map(draft.stories.map((story) => [story.id, story]));
  const journeyById = new Map(
    storyCompositions(draft).map((journey) => [journey.id, journey]),
  );
  const journeyUsers = new Map<string, Set<string>>();
  function usersIn(journey: DomainJourneyAST) {
    let users = journeyUsers.get(journey.id);
    if (!users) {
      users = implicitUsers(draft, id, journey);
      journeyUsers.set(journey.id, users);
    }
    return users;
  }
  for (const [i, story] of draft.stories.entries()) {
    const path = ['stories', i];
    for (const [j, prerequisite] of (story.prerequisites ?? []).entries())
      direct(prerequisite, 'storyId', [...path, 'prerequisites', j]);
    if (story.forkedFrom)
      direct(story.forkedFrom, 'storyId', [...path, 'forkedFrom']);
    if (storyUsers)
      for (const [j, tag] of (story.tags ?? []).entries())
        if (tag === `variation:${id}`)
          change(story.tags!, j, [...path, 'tags'], `variation:${newId}`);
    if (!referenceUsers.has(story.id)) continue;
    for (const [j, step] of story.steps.entries()) {
      const stepPath = [...path, 'steps', j];
      dependencyList(step.basedOn, [...stepPath, 'basedOn']);
      for (const key of Object.keys(step.uses ?? {}))
        qualified(step.uses!, key, [...stepPath, 'uses']);
      for (const [key, parameter] of Object.entries(step.pathParameters ?? {}))
        qualified(parameter, 'stepRef', [...stepPath, 'pathParameters', key]);
    }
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
  }

  if (storyUsers) {
    for (const [i, { targetRefs }] of (draft.assumptions ?? []).entries())
      for (const [j, target] of targetRefs.entries())
        direct(target, 'storyId', ['assumptions', i, 'targetRefs', j]);
    for (const [i, dispute] of (draft.disputes ?? []).entries()) {
      if (dispute.fieldTarget)
        direct(dispute.fieldTarget.targetStepRef, 'storyId', [
          'disputes',
          i,
          'fieldTarget',
          'targetStepRef',
        ]);
      for (const [j, { stepRef }] of dispute.evidenceChain.entries())
        direct(stepRef, 'storyId', [
          'disputes',
          i,
          'evidenceChain',
          j,
          'stepRef',
        ]);
    }
  }

  for (const [i, business] of (draft.businessStories ?? []).entries()) {
    const { assembly, tags } = business;
    if (!assembly) continue;
    const path = ['businessStories', i, 'assembly'];
    if (kind === 'domain_story' && assembly.prerequisites) {
      for (const [j] of assembly.prerequisites.entries())
        direct(assembly.prerequisites, j, [...path, 'prerequisites']);
    }
    if (!storyUsers) continue;
    if (tags)
      for (const [j, tag] of tags.entries())
        if (tag === `variation:${id}`)
          change(tags, j, ['businessStories', i, 'tags'], `variation:${newId}`);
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
        if (
          ref.startsWith(refPrefix) &&
          usersIn(journeyById.get(business.id)!).has(slotOwner)
        )
          qualified(binding.inputBindings, key, [
            ...bindingPath,
            'inputBindings',
          ]);
    }
  }

  for (const [i, story] of (draft.domainStories ?? []).entries()) {
    const path = ['domainStories', i];
    for (const [j, prerequisite] of (story.prerequisites ?? []).entries())
      direct(prerequisite, 'storyId', [...path, 'prerequisites', j]);
    if (!referenceUsers.has(story.id)) continue;
    for (const [j, step] of story.steps.entries()) {
      const stepPath = [...path, 'steps', j];
      qualified(step, 'parentStepRef', stepPath);
      qualified(step, 'targetStepRef', stepPath);
      qualified(step, 'entitlementRef', stepPath);
      for (const key of Object.keys(step.uses ?? {}))
        qualified(step.uses!, key, [...stepPath, 'uses']);
    }
  }

  for (const [i, story] of draft.readStories.entries()) {
    const path = ['readStories', i];
    if (kind === 'story') direct(story, 'fulfillmentStoryRef', path);
    for (const [j, prerequisite] of (story.prerequisites ?? []).entries())
      direct(prerequisite, 'storyId', [...path, 'prerequisites', j]);
    if (story.forkedFrom)
      direct(story.forkedFrom, 'storyId', [...path, 'forkedFrom']);
    if (!referenceUsers.has(story.fulfillmentStoryRef ?? story.id)) continue;
    for (const [j, step] of story.steps.entries()) {
      const stepPath = [...path, 'steps', j];
      qualified(step, 'sourceStepRef', stepPath);
      qualified(step, 'entitlementRef', stepPath);
    }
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
  }

  for (const [i, rule] of draft.rules.entries()) {
    for (const [j, example] of (rule.counterexamples ?? []).entries()) {
      const path = ['rules', i, 'counterexamples', j];
      if (kind !== 'read_story') direct(example, 'storyId', path);
      if (!example.basedOn?.some((ref) => ref.startsWith(refPrefix))) continue;
      if (kind === 'domain_story' && example.storyId === id) {
        dependencyList(example.basedOn, [...path, 'basedOn']);
      } else if (storyUsers) {
        const journey = journeyById.get(example.storyId);
        const owner =
          journey && journey.status !== 'NEEDS_REBIND'
            ? resolveJourneyLineage(draft, journey.id).steps.find(
                ({ step }) => step.id === example.atStepId,
              )?.storyId
            : (journey?.rootStoryId ?? example.storyId);
        if (owner && (journey ? usersIn(journey) : storyUsers).has(owner))
          dependencyList(example.basedOn, [...path, 'basedOn']);
      }
    }
  }
  commitMigration();
  return changes;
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
