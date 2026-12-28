import type {
  Assumption,
  DisputePlayback,
  EntityCreation,
} from '@evidence/schema';

type AssumptionResolution =
  | { id: string; action: 'confirm' | 'dismiss' | 'reopen' }
  | { id: string; action: 'select_alternative'; alternativeId: string }
  | { id: string; action: 'override'; choice: Assumption['currentChoice'] };

type FlowRename = {
  source: {
    kind: 'story' | 'journey' | 'domain_story' | 'read_story';
    id: string;
  };
} & ({ mode: 'title'; newTitle: string } | { mode: 'id'; newId: string });

type DependencySocket =
  | ({ mode: 'create' } & Pick<EntityCreation, 'key' | 'name' | 'label'>)
  | { mode: 'reuse'; ref: string }
  | { mode: 'auto' };

/** Host-authorized operations, not commands available to EML authors. */
export type AdministrativeCommand =
  | {
      op: 'update_model_manifest';
      name?: string;
      description?: string | null;
      entryContextRefs?: string[];
      readme?: string | null;
    }
  | { op: 'record_assumptions'; assumptions: Assumption[] }
  | { op: 'resolve_assumptions'; resolutions: AssumptionResolution[] }
  | { op: 'upsert_dispute_playbacks'; disputes: DisputePlayback[] }
  | { op: 'review_dispute'; id: string; status: DisputePlayback['status'] }
  | { op: 'rename_flow'; rename: FlowRename; previewRevision: string }
  | {
      op: 'rename_ubiquitous_term';
      target:
        | { kind: 'entity'; entityId: string }
        | { kind: 'activity'; storyId: string; stepId: string };
      previousLabel: string;
      label: string;
    }
  | {
      op: 'roleify_and_invert_dependency';
      targetConfirmationRef: string;
      providerConfirmationRef: string;
      socket: DependencySocket;
    };
