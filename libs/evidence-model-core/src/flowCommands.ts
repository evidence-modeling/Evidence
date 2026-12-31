import type {
  AggregateStory,
  BusinessStory,
  DomainStory,
  DomainStoryAST,
  FulfillmentStory,
  ReadStoryAST,
  Story,
  StoryStepAST,
} from '@evidence/schema';

type StepEdit = Pick<StoryStepAST, 'id'> &
  Partial<Omit<StoryStepAST, 'id' | 'values'>> &
  (
    | {
        values?: StoryStepAST['values'];
        removeValues?: string[];
        replaceValues?: never;
      }
    | {
        replaceValues: StoryStepAST['values'];
        values?: never;
        removeValues?: never;
      }
  );

/** Host edits that are not part of the EML story/journey vocabulary. */
export type FlowCommand =
  | {
      op: 'edit_story_sources';
      upsert?: (Story | BusinessStory | DomainStory | FulfillmentStory)[];
      remove?: {
        type: 'story' | 'business_story' | 'domain_story' | 'fulfillment_story';
        id: string;
      }[];
    }
  | { op: 'domain_story'; story: AggregateStory }
  | { op: 'read_story'; story: ReadStoryAST }
  | {
      op: 'edit_story';
      storyId: string;
      cast?: DomainStoryAST['cast'];
      storytelling?: DomainStoryAST['storytelling'];
      steps?: { upsert?: StepEdit[]; remove?: string[]; order?: string[] };
    }
  | {
      op: 'describe_flow';
      type: 'journey' | 'story' | 'domain_story' | 'read_story';
      id: string;
      description: string | null;
    }
  | {
      /** Explicit cleanup differs from EML's non-cascading remove. */
      op: 'delete_flows';
      storyIds?: string[];
      journeyIds?: string[];
      cascade?: boolean;
      recycleDomainRefs?: string[];
      deleteJourneys?: boolean;
    };
