import {
  buildDeliveryRoutes,
  createReadStoryProjection,
  resolveEffectiveRoutes,
} from '@evidence/api/delivery';
import { assertValidDomainModel } from '@evidence/model-core';
import { configForModelDirectory } from '@evidence/model-io';
import {
  createModelSession,
  createReadStorySynthesizer,
} from '@evidence/model-session';
import type { DomainModelDocument } from '@evidence/schema';

function projection(directory: string) {
  return createReadStoryProjection(
    () => configForModelDirectory(directory).delivery,
  );
}

/** Editor-backed and headless hosts resolve the same live delivery policy. */
export function createAuthoringSession(
  directory: string,
  document: DomainModelDocument,
) {
  return createModelSession({
    document,
    maintainReads: createReadStorySynthesizer(projection(directory)),
  });
}

/** Explicit read synchronization is maintenance, not a new authored story. */
export function synchronizeReads(
  directory: string,
  document: DomainModelDocument,
) {
  const readStories = projection(directory)(document);
  assertValidDomainModel({ ...document, readStories });
  return readStories;
}

/** Compare only newly conflicting routes; an existing conflict must remain repairable. */
export function newReadRoleConflict(
  before: DomainModelDocument,
  after: DomainModelDocument,
) {
  if (
    before.readStories === after.readStories ||
    !after.readStories.some((story) =>
      story.steps.some((step) => step.deniedActorRefs?.length),
    )
  )
    return false;
  const routes = buildDeliveryRoutes(after);
  const conflicts = (doc: DomainModelDocument) =>
    resolveEffectiveRoutes(doc, routes)
      .diagnostics.filter((d) => d.code === 'API_READ_ROLE_CONFLICT')
      .map((d) => d.targetRef);
  const next = conflicts(after);
  if (!next.length) return false;
  const existing = new Set(conflicts(before));
  return next.some((ref) => !existing.has(ref));
}
