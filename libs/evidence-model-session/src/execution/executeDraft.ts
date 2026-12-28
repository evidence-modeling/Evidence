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
  explicitReadIds?: ReadonlySet<string>;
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
  explicitReadIds: ReadonlySet<string> | undefined,
) {
  const retained = new Set(after.readStories.map(({ id }) => id));
  const generated = before.readStories.filter(
    (story) =>
      story.origin !== 'authored' &&
      !retained.has(story.id) &&
      !explicitReadIds?.has(story.id),
  );
  return generated.length
    ? { ...after, readStories: [...after.readStories, ...generated] }
    : after;
}

/** Projection may refresh other reads, but explicit edits own their final values. */
function reconcileReadEdits(
  staged: DomainModelDocument['readStories'],
  projected: DomainModelDocument['readStories'],
  explicitReadIds: ReadonlySet<string> | undefined,
) {
  if (!explicitReadIds || projected === staged) return projected;
  const edited = new Map<string, (typeof staged)[number]>();
  for (const read of staged)
    if (explicitReadIds.has(read.id)) edited.set(read.id, read);
  const next: typeof projected = [];
  for (const read of projected) {
    if (!explicitReadIds.has(read.id)) next.push(read);
    else {
      const replacement = edited.get(read.id);
      if (replacement) {
        next.push(replacement);
        edited.delete(read.id);
      }
    }
  }
  for (const read of edited.values()) next.push(read);
  return next;
}

/** One isolated recipe, one final validation, one reversible change. No session
 * state, publication or persistence is touched while preparing the candidate. */
export function executeDraft(
  before: DomainModelDocument,
  execution: DraftExecution,
): PreparedChange {
  const { maintainReads, reads, renameFlow, explicitReadIds } = execution;
  const [document, patches, inverse] = produceWithPatches(before, (draft) => {
    try {
      let retained: DomainModelDocument['readStories'] | undefined;
      if (maintainReads && reads === 'rewrite-sources') {
        // Explicit read commands still need to see their existing targets.
        for (let i = 0; i < before.readStories.length; i++) {
          const read = before.readStories[i]!;
          if (read.origin === 'authored' || explicitReadIds?.has(read.id)) {
            if (retained) retained.push(draft.readStories[i]!);
          } else {
            retained ??= draft.readStories.slice(0, i);
          }
        }
        if (retained) draft.readStories = retained;
      }
      execution.apply(draft);
      if (maintainReads && reads !== 'preserve') {
        const after = current(draft);
        const projected = maintainReads(
          before,
          retained ? projectionSource(before, after, explicitReadIds) : after,
        );
        const next = reconcileReadEdits(
          after.readStories,
          projected,
          explicitReadIds,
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
