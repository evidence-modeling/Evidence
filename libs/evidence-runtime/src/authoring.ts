import {
  buildDeliveryRoutes,
  resolveEffectiveRoutes,
} from '@evidence/api/delivery';
import type { DomainModelDocument } from '@evidence/schema';

function readDiagnostics(document: DomainModelDocument, knownDenials = false) {
  if (
    !knownDenials &&
    !document.readStories.some((story) =>
      story.steps.some((step) => step.deniedActorRefs?.length),
    ) &&
    !document.domainStories?.some((story) =>
      story.steps.some((step) => step.deniedActorRefs?.length),
    ) &&
    !document.stories.some((story) =>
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
    before.businessStories === after.businessStories
  )
    return false;

  const conflict = 'API_READ_ROLE_CONFLICT';
  const next = readDiagnostics(after);
  if (!next?.some((d) => d.code === conflict)) return false;

  const previous = readDiagnostics(
    before,
    before.readStories === after.readStories &&
      before.domainStories === after.domainStories &&
      before.stories === after.stories,
  );
  if (!previous) return true;
  const existing = new Set<string | undefined>();
  for (const d of previous) if (d.code === conflict) existing.add(d.targetRef);
  return next.some((d) => d.code === conflict && !existing.has(d.targetRef));
}
