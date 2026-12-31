import { current, isDraft } from 'immer';
import {
  applyStoryCatalog,
  isGeneratedStoryComposition,
  authoredStories,
  storyCatalog,
  storySources,
  StorySourceProjectionError,
} from '@evidence/model-core';
import {
  equalJsonData,
  type DomainModelDocument,
  type Story,
} from '@evidence/schema';
import { fail } from './guards.js';

function compile<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (
      error instanceof StorySourceProjectionError ||
      (error instanceof Error && error.constructor === Error)
    )
      fail('operator.rejected', error.message);
    throw error;
  }
}

// Override expansion clones JSON values. Never give structuredClone an Immer proxy.
export function readCatalog(document: DomainModelDocument) {
  return compile(() =>
    authoredStories(isDraft(document) ? current(document) : document),
  );
}

export function saveCatalog(document: DomainModelDocument, stories: Story[]) {
  compile(() => applyStoryCatalog(document, stories));
}

/** Recompile callers after an IR edit. The projection owns only the fields it
 * can represent: preserve original sections, call sites and inferred ownership. */
export function refreshCallers(
  document: DomainModelDocument,
  edited?: ReadonlySet<string>,
) {
  if (!document.storyCatalog) return;
  const model = isDraft(document) ? current(document) : document;
  const layout = model.storyCatalog!;
  const originals = new Map(layout.sources.map((s) => [s.id, s]));
  const hidden = new Set(layout.generated);
  for (const id of edited ?? [])
    if (hidden.has(id))
      fail('operator.rejected', `「${id}」是生成的步骤组，请修改原故事。`);
  const projected = compile(() =>
    storyCatalog(storySources({ ...model, storyCatalog: undefined })),
  );
  const byId = new Map(
    projected.filter((s) => !hidden.has(s.id)).map((s) => [s.id, s]),
  );
  const stories = [...new Set([...originals.keys(), ...byId.keys()])]
    .flatMap((id) => byId.get(id) ?? [])
    .map((story) => {
      const original = originals.get(story.id);
      if (!original) return story;
      originals.delete(story.id);
      if (!edited?.has(story.id))
        return story.composition
          ? { ...original, composition: story.composition }
          : original;
      if (story.composition) {
        const next = {
          ...original,
          title: story.title,
          composition: story.composition,
        };
        if (story.description !== undefined)
          next.description = story.description;
        else delete next.description;
        if (story.tags) next.tags = story.tags;
        else delete next.tags;
        return next;
      }
      const scene = original.scenes[0]!;
      if (
        original.scenes.length !== 1 ||
        scene.steps.some((s) => s.kind !== 'operation')
      )
        fail('operator.rejected', `请提交「${story.id}」的完整原故事。`);
      if (original.provenance === 'record') story.provenance = 'record';
      if (!original.contextRef) delete story.contextRef;
      if (!original.rootEntityRef) delete story.rootEntityRef;
      const originalSteps = new Map(scene.steps.map((step) => [step.id, step]));
      const steps = story.scenes[0]!.steps;
      for (const step of steps) {
        const old = originalSteps.get(step.id);
        if (step.kind !== 'operation' || old?.kind !== 'operation') continue;
        if (old.contextRef) step.contextRef = old.contextRef;
        if (old.rootEntityRef) step.rootEntityRef = old.rootEntityRef;
      }
      story.scenes = [{ ...scene, steps }];
      if (!original.provenance && story.provenance === 'simulation')
        delete story.provenance;
      return story;
    });
  if (originals.size)
    fail(
      'operator.rejected',
      `故事「${originals.keys().next().value}」缺少对应的执行记录。`,
    );
  saveCatalog(document, stories);
}

/** IR recycling cannot remove a generated instance independently or rewrite
 * a source whose callers survive only in the unflattened layout. */
export function needsCatalogDeletion(
  document: DomainModelDocument,
  id: string,
) {
  if (document.businessStories?.some((s) => s.id === id)) return true;
  const catalog = document.storyCatalog;
  if (!catalog) return false;
  if (catalog.generated.includes(id)) return true;
  return catalog.sources.some((s) => {
    if (
      !s.scenes.some((scene) =>
        scene.steps.some(
          (step) => step.kind === 'reference' && step.storyRef === id,
        ),
      )
    )
      return false;
    const owner =
      s.composition && document.businessStories?.find((b) => b.id === s.id);
    return !owner || !isGeneratedStoryComposition(document, owner);
  });
}

/** Flattened scenes can omit an entire named call (notably narrative-only
 * references). Include the original links when following users transitively. */
export function storyUsers(
  document: DomainModelDocument,
  ids: Iterable<string>,
) {
  const users = new Map<string, string[]>();
  function link(source: string, caller: string) {
    const entries = users.get(source);
    if (entries) entries.push(caller);
    else users.set(source, [caller]);
  }
  for (const story of document.storyCatalog?.sources ?? [])
    for (const scene of story.scenes)
      for (const step of scene.steps)
        if (step.kind === 'reference') link(step.storyRef, story.id);
  for (const { id, scenes, assembly } of document.businessStories ?? []) {
    for (const scene of scenes)
      if (scene.kind !== 'narrative') link(scene.storyRef, id);
    if (!assembly) continue;
    link(assembly.rootStoryRef, id);
    for (const ref of assembly.prerequisites ?? []) link(ref, id);
    for (const binding of assembly.prerequisiteBindings ?? [])
      if (binding.providerStoryId) link(binding.providerStoryId, id);
    for (const binding of assembly.roleBindings ?? [])
      link(binding.providerStoryId, id);
  }
  for (const partition of [
    document.stories,
    document.domainStories ?? [],
    document.readStories,
  ])
    for (const story of partition) {
      if ('forkedFrom' in story && story.forkedFrom)
        link(story.forkedFrom.storyId, story.id);
      for (const edge of story.prerequisites ?? [])
        link(edge.storyId, story.id);
    }
  const affected = new Set(ids);
  for (const id of affected)
    for (const user of users.get(id) ?? []) affected.add(user);
  for (const id of document.storyCatalog?.generated ?? []) affected.delete(id);
  return affected;
}

export function assertStorySnapshot(document: DomainModelDocument) {
  if (document.manifest.storyFormat !== 2)
    fail(
      'transaction.invalidSource',
      '故事格式不兼容。请先将模型迁移到 storyFormat 2。',
    );
  const model = isDraft(document) ? current(document) : document;
  if (!model.storyCatalog) return;
  const expected = { ...model };
  saveCatalog(expected, model.storyCatalog.sources);
  for (const key of [
    'stories',
    'readStories',
    'businessStories',
    'domainStories',
  ] as const) {
    if (!equalJsonData(expected[key], model[key]))
      fail(
        'transaction.invalidSource',
        '故事执行索引与原稿不一致，不能单独修改执行结果。',
      );
  }
  if (
    !equalJsonData(
      expected.storyCatalog?.generated,
      model.storyCatalog.generated,
    )
  )
    fail('transaction.invalidSource', '生成的步骤组与原稿不一致。');
}
