import { current, isDraft } from 'immer';
import {
  storyIndexMismatch,
  storySources,
  StorySourceProjectionError,
} from '@evidence/model-core';
import { StoryCatalogSchema, type DomainModelDocument } from '@evidence/schema';
import { ModelMutationError } from '../mutations/errors.js';

export function withCatalogErrors<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (
      error instanceof StorySourceProjectionError ||
      (error instanceof Error && error.constructor === Error)
    )
      throw new ModelMutationError('operator.rejected', error.message);
    throw error;
  }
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
    throw new ModelMutationError(
      'transaction.invalidSource',
      '故事格式不兼容。请先将模型迁移到 storyFormat 2。',
    );
  const model = isDraft(document) ? current(document) : document;
  if (!model.storyCatalog) return;
  StoryCatalogSchema.parse(model.storyCatalog.sources);
  const mismatch = withCatalogErrors(() =>
    storyIndexMismatch(model, storySources(model)),
  );
  if (mismatch)
    throw new ModelMutationError(
      'transaction.invalidSource',
      mismatch === 'generated'
        ? '生成的步骤组与原稿不一致。'
        : '故事执行索引与原稿不一致，不能单独修改执行结果。',
    );
}
