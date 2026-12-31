import type { Story } from '@evidence/schema';

/** Host edits outside EML's authoring vocabulary. */
export type FlowCommand =
  | {
      op: 'edit_story_sources';
      upsert?: Story[];
      remove?: { type: 'story'; id: string }[];
    }
  | {
      /** Explicit cleanup differs from EML's non-cascading remove. */
      op: 'delete_flows';
      storyIds: string[];
      cascade?: boolean;
      recycleDomainRefs?: string[];
      deleteCompositions?: boolean;
    };
