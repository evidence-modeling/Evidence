import { current, produceWithPatches, type Draft } from 'immer';
import { assertValidDomainModel } from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';
import { reopenChangedEvidence } from '../mutations/storyReviewMutations.js';
import {
  documentChanges,
  type DocumentChanges,
} from '../session/documentChanges.js';
import type { JsonPatchOperation } from '../session/jsonPatchSchema.js';
import { toJsonPatches } from '../session/jsonPatches.js';

export type MaintainReads = (
  before: DomainModelDocument,
  after: DomainModelDocument,
) => DomainModelDocument['readStories'];

export type ReadPolicy = 'preserve' | 'refresh' | 'rewrite-sources';

interface DraftExecution {
  maintainReads?: MaintainReads;
  reads: ReadPolicy;
  renameFlow?: boolean;
  apply(draft: Draft<DomainModelDocument>): void;
  /** Explicit decisions concern the final proof, after automatic reopening. */
  decide?(draft: Draft<DomainModelDocument>): void;
  onError?(error: unknown, draft: Draft<DomainModelDocument>): void;
}

/** Stale generated reads must not constrain edits to their source story. Keep
 * their identities available to the projector unless the edit replaced them. */
function projectionSource(
  before: DomainModelDocument,
  after: DomainModelDocument,
) {
  const retained = new Set(after.readStories.map(({ id }) => id));
  const generated = before.readStories.filter(
    (story) => story.origin !== 'authored' && !retained.has(story.id),
  );
  return generated.length
    ? { ...after, readStories: [...after.readStories, ...generated] }
    : after;
}

/** One isolated recipe, one final validation, one reversible change. No session
 * state, publication or persistence is touched while preparing the candidate. */
export function executeDraft(
  before: DomainModelDocument,
  execution: DraftExecution,
): PreparedChange {
  const { maintainReads, reads, renameFlow } = execution;
  const rewriting =
    maintainReads &&
    reads === 'rewrite-sources' &&
    before.readStories.some((story) => story.origin !== 'authored');
  const [document, patches, inverse] = produceWithPatches(before, (draft) => {
    try {
      if (rewriting)
        draft.readStories = draft.readStories.filter(
          (story) => story.origin === 'authored',
        );
      execution.apply(draft);
      if (maintainReads && reads !== 'preserve') {
        const after = current(draft);
        const next = maintainReads(
          before,
          rewriting ? projectionSource(before, after) : after,
        );
        if (next !== after.readStories) draft.readStories = next;
      }
      if (!renameFlow) reopenChangedEvidence(before, draft);
      execution.decide?.(draft);
      assertValidDomainModel(draft);
    } catch (error) {
      // Capture input locations before Immer revokes the draft.
      execution.onError?.(error, draft);
      throw error;
    }
  });
  const changes = documentChanges(before, document);
  // A flow ID migration moves an existing record; it does not create one.
  if (renameFlow) changes.createdIds = [];
  return {
    document,
    patches: toJsonPatches(patches),
    inversePatches: toJsonPatches(inverse),
    changes,
  };
}

export interface PreparedChange {
  readonly document: DomainModelDocument;
  readonly patches: readonly JsonPatchOperation[];
  readonly inversePatches: readonly JsonPatchOperation[];
  readonly changes: DocumentChanges;
}
