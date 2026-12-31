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

interface DraftExecution {
  renameFlow?: boolean;
  apply(draft: Draft<DomainModelDocument>): void;
  decide?(draft: Draft<DomainModelDocument>): void;
  onError?(error: unknown, draft: Draft<DomainModelDocument>): void;
}

export function executeDraft(
  before: DomainModelDocument,
  execution: DraftExecution,
): PreparedChange {
  const { renameFlow } = execution;
  const [document, patches, inverse] = produceWithPatches(before, (draft) => {
    try {
      execution.apply(draft);
      if (!renameFlow) reopenChangedEvidence(before, draft);
      execution.decide?.(draft);
      assertValidDomainModel(current(draft));
    } catch (error) {
      execution.onError?.(error, draft);
      throw error;
    }
  });
  const changes = documentChanges(before, document);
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
