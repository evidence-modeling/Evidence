import { current, isDraft } from 'immer';
import {
  storyExecutionIndex,
  StorySourceProjectionError,
} from '@evidence/model-core';
import {
  assertStoryExecutionLinks,
  DomainModelDocumentSyntaxSchema,
  isDomainModelDocumentShape,
  StoryCatalogSchema,
  type DomainModelDocument,
} from '@evidence/schema';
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

/** Resolve references before flattening so narrative-only calls and aliases
 * remain associated with the authored owner. */
export function storyDependents(document: DomainModelDocument) {
  const users = new Map<string, string[]>();
  function link(source: string, caller: string) {
    const entries = users.get(source);
    if (entries) entries.push(caller);
    else users.set(source, [caller]);
  }
  for (const story of document.stories) {
    const { id, composition, forkedFrom } = story;
    if (forkedFrom) link(forkedFrom.storyId, id);
    for (const edge of story.prerequisites ?? []) link(edge.storyId, id);
    for (const scene of story.scenes)
      for (const step of scene.steps)
        if (step.kind === 'reference') link(step.storyRef, id);
    if (!composition) continue;
    link(composition.rootStoryRef, id);
    for (const ref of composition.prerequisites ?? []) link(ref, id);
    for (const binding of composition.prerequisiteBindings ?? [])
      if (binding.providerStoryId) link(binding.providerStoryId, id);
    for (const binding of composition.roleBindings ?? [])
      link(binding.providerStoryId, id);
  }
  return users;
}

export function storyUsers(
  document: DomainModelDocument,
  ids: Iterable<string>,
) {
  const users = storyDependents(document);
  const affected = new Set(ids);
  for (const id of affected)
    for (const user of users.get(id) ?? []) affected.add(user);
  return affected;
}

export function assertStorySnapshot(
  document: DomainModelDocument,
  boundary: 'editor' | 'patch' = 'editor',
) {
  const model = isDraft(document) ? current(document) : document;
  // An editor can open a draft to repair unrelated entity or rule diagnostics.
  // RFC patches can replace any part of the document, including the root.
  if (boundary === 'patch') DomainModelDocumentSyntaxSchema.parse(model);
  else {
    if (!isDomainModelDocumentShape(model))
      throw new ModelMutationError(
        'transaction.invalidSource',
        '模型文档必须使用 stories 原稿，不能包含旧故事容器。',
      );
    StoryCatalogSchema.parse(model.stories);
  }
  if (model.manifest.storyFormat !== 2)
    throw new ModelMutationError(
      'transaction.invalidSource',
      '故事格式不兼容。请先将模型迁移到 storyFormat 2。',
    );
  withCatalogErrors(() =>
    assertStoryExecutionLinks(storyExecutionIndex(model).sources),
  );
}
