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

function readDiagnostics(document: DomainModelDocument, knownDenials = false) {
  if (
    !knownDenials &&
    !document.readStories.some((story) =>
      story.steps.some((step) => step.deniedActorRefs?.length),
    )
  )
    return undefined;
  return resolveEffectiveRoutes(document, buildDeliveryRoutes(document))
    .diagnostics;
}

/** Compare only newly conflicting routes; an existing conflict must remain repairable. */
export function newReadRoleConflict(
  before: DomainModelDocument,
  after: DomainModelDocument,
) {
  if (
    before.readStories === after.readStories &&
    before.entities === after.entities &&
    before.relationships === after.relationships &&
    before.rules === after.rules &&
    before.stories === after.stories &&
    before.domainStories === after.domainStories &&
    before.journeys === after.journeys
  )
    return false;

  const conflict = 'API_READ_ROLE_CONFLICT';
  const next = readDiagnostics(after);
  if (!next?.some((d) => d.code === conflict)) return false;

  const previous = readDiagnostics(
    before,
    before.readStories === after.readStories,
  );
  if (!previous) return true;
  const existing = new Set<string | undefined>();
  for (const d of previous) if (d.code === conflict) existing.add(d.targetRef);
  return next.some((d) => d.code === conflict && !existing.has(d.targetRef));
}
