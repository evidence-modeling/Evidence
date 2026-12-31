export interface DiscussionIdentity {
  id: string;
  fingerprint: string;
}

export interface DiscussionDecision extends DiscussionIdentity {
  decision: 'answered' | 'later';
  text?: string;
  at?: string;
  speaker?: string;
  meaning?: 'investigate' | 'undecided' | 'conflict' | 'instance' | 'proposal';
  subject?: {
    title: string;
    question: string;
    entityId: string;
    flowId?: string;
    stepRef?: string;
    fieldKey?: string;
  };
}

export type ClueTarget =
  | { kind: 'project' }
  | { kind: 'object'; id: string; fieldKey?: string }
  | {
      kind: 'call';
      storyId: string;
      stepRef?: string;
      instancePath?: string[];
      fieldKey?: string;
      entityId?: string;
    };

export interface IntakeClue extends DiscussionIdentity {
  origin: 'statement' | 'material' | 'example';
  quote: string;
  material?: { name: string; location?: string };
  question: string;
  followUp?: string;
  impact: string;
  target: ClueTarget;
  result?: { storyId: string; checkpointId: string; revision: number };
}

/** Local observation criteria, not authored story inputs or model assertions. */
export interface ComparisonCaseInput {
  baseStoryId: string;
  storyId: string;
  stepRef: string;
  entityId: string;
  field: string;
  valueType: string;
  inputSource: string;
  inputIdentity: string;
  attribution: string;
  subject: string;
  period: string;
  currency: string;
  unit: string;
  trigger: string;
  completion: string;
  revision: number;
  sourceDigest: string;
  use: 'holdout' | 'regression';
  expected: string | number | boolean | null;
}

export interface ComparisonCase extends ComparisonCaseInput {
  id: string;
  recordedAt: string;
  usedAtRevision?: number;
}

export interface DiscussionSnapshot {
  version: 2;
  revision: number;
  decisions: DiscussionDecision[];
  clues: IntakeClue[];
  comparisonCases?: ComparisonCase[];
  selected?: string;
  migrationConflict?: true;
  imported?: string[];
}

export type DiscussionCommand =
  | { kind: 'read'; legacy?: string }
  | { kind: 'export' }
  | { kind: 'record'; base: number; entry: DiscussionDecision }
  | { kind: 'retain'; base: number; clue: Omit<IntakeClue, 'id' | 'result'> }
  | { kind: 'select'; base: number; id: string }
  | { kind: 'retainComparisonCase'; base: number; item: ComparisonCaseInput }
  | { kind: 'useComparisonCase'; base: number; id: string; revision: number }
  | {
      kind: 'associate';
      base: number;
      id: string;
      result: NonNullable<IntakeClue['result']>;
    };

export interface DiscussionResult {
  snapshot: DiscussionSnapshot;
  migrated?: true;
  stale?: true;
  archive?: {
    legacyKey: string;
    rollback: DiscussionDecision[];
    rollbackSnapshot: Omit<DiscussionSnapshot, 'comparisonCases'>;
  };
}
