import { current, produceWithPatches, type Draft } from 'immer';
import { assertValidDomainModel } from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';
import { fail } from '../mutations/guards.js';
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

export type ReadEdits = Map<string, 'description' | 'replace'>;

interface DraftExecution {
  maintainReads?: MaintainReads;
  reads: ReadPolicy;
  readEdits?: ReadEdits;
  renameFlow?: boolean;
  apply(draft: Draft<DomainModelDocument>): void;
  /** Explicit decisions concern the final proof, after automatic reopening. */
  decide?(draft: Draft<DomainModelDocument>): void;
  onError?(error: unknown, draft: Draft<DomainModelDocument>): void;
}

type ReadStory = DomainModelDocument['readStories'][number];

function withDescription(read: ReadStory, description: string | undefined) {
  if (read.description === description) return read;
  const updated = { ...read };
  if (description === undefined) delete updated.description;
  else updated.description = description;
  return updated;
}

/** Restore stripped reads in baseline order. A deleted authored read reserves
 * its routes and ID during synthesis only, so surviving companions keep theirs. */
function projectionSource(
  before: DomainModelDocument,
  after: DomainModelDocument,
  edits: ReadEdits | undefined,
) {
  const staged = new Map(after.readStories.map((read) => [read.id, read]));
  const readStories: DomainModelDocument['readStories'] = [];
  for (const read of before.readStories) {
    const current = staged.get(read.id);
    if (current) {
      // A description is an annotation on the result, not a projection input.
      readStories.push(
        edits?.get(read.id) === 'description'
          ? withDescription(current, read.description)
          : current,
      );
      staged.delete(read.id);
    } else if (
      read.origin === 'authored' ? edits?.has(read.id) : !edits?.has(read.id)
    ) {
      readStories.push(read);
    }
  }
  for (const read of staged.values()) readStories.push(read);
  return { ...after, readStories };
}

function reconcileReadEdits(
  staged: DomainModelDocument['readStories'],
  projected: DomainModelDocument['readStories'],
  edits: ReadEdits | undefined,
) {
  if (!edits || projected === staged) return projected;
  const edited = new Map<string, (typeof staged)[number]>();
  for (const read of staged) if (edits.has(read.id)) edited.set(read.id, read);
  const next: typeof projected = [];
  for (const read of projected) {
    const operation = edits.get(read.id);
    if (!operation) {
      next.push(read);
      continue;
    }
    const replacement = edited.get(read.id);
    if (!replacement) continue;
    next.push(
      operation === 'replace'
        ? replacement
        : withDescription(read, replacement.description),
    );
    edited.delete(read.id);
  }
  for (const read of edited.values()) {
    if (edits.get(read.id) === 'description')
      fail(
        'flow.notFound',
        `查阅故事「${read.id}」在重新生成后已不存在，请重新选择说明目标。`,
        [],
        {
          objectRef: read.id,
          field: ['description'],
        },
      );
    next.push(read);
  }
  return next;
}

/** One isolated recipe, one final validation, one reversible change. No session
 * state, publication or persistence is touched while preparing the candidate. */
export function executeDraft(
  before: DomainModelDocument,
  execution: DraftExecution,
): PreparedChange {
  const { maintainReads, reads, renameFlow, readEdits } = execution;
  const [document, patches, inverse] = produceWithPatches(before, (draft) => {
    try {
      let retained: DomainModelDocument['readStories'] | undefined;
      if (maintainReads && reads === 'rewrite-sources') {
        // Explicit read commands still need to see their existing targets.
        for (let i = 0; i < before.readStories.length; i++) {
          const read = before.readStories[i]!;
          if (read.origin === 'authored' || readEdits?.has(read.id)) {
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
          retained || readEdits
            ? projectionSource(before, after, readEdits)
            : after,
        );
        const next = reconcileReadEdits(
          after.readStories,
          projected,
          readEdits,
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
