import type { Story } from '@evidence/schema';

export type FlowCommand =
  | {
      op: 'edit_story_sources';
      upsert?: Story[];
      remove?: { type: 'story'; id: string }[];
    }
  | {
      op: 'delete_flows';
      storyIds: string[];
      cascade?: boolean;
      recycleDomainRefs?: string[];
      deleteCompositions?: boolean;
    };
