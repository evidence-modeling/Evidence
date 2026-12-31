import type { SensorReport } from '@evidence/model-core';

import type { StoryReviewFocus } from '@evidence/model-session';

export interface RehearsalScope {
  flowId: string;
  fromStep: number;
  toStep: number;
}

export interface WhatIfFocus {
  kind: 'what_if';
  flowId: string;
  storyId: string;
  stepId: string;
  stepRef?: string;
  entityId: string;
  triggerSummary?: string;
  triggerKind?:
    | 'missing_confirmation'
    | 'late_confirmation'
    | 'deficit'
    | 'quality_failed'
    | 'missing_proof';
  targetedRuleId?: string;
}

type StoryStep = { storyId: string; stepId: string };
export interface ReviewDiscussion {
  target:
    | { kind: 'assumption' | 'dispute'; id: string }
    | (StoryStep & { kind: 'step'; fieldName?: string });
  flowId?: string;
  step?: StoryStep;
  sequence?: number;
}

export type InquiryFocus = (
  | {
      kind: 'entities';
      nodeIds: readonly string[];
      businessQuestion?: { id: string; fingerprint: string; stepRef?: string };
      rehearsal?: RehearsalScope;
    }
  | { kind: 'relationship'; edgeId: string }
) & {
  readOnly?: true;
  inquiry?: 'trace';
};

export type AgentTurnFocus =
  | InquiryFocus
  | WhatIfFocus
  | {
      kind: 'canvas';
      readOnly?: true;
      storyReviewFocus?: StoryReviewFocus;
      rehearsal?: RehearsalScope;
    };

export type {
  StoryReviewComment,
  StoryReviewFocus,
} from '@evidence/model-session';

export interface AgentProjectInput {
  rootPath: string;
}

export interface SensorReportInput extends AgentProjectInput {
  persistenceId: string;
}

export interface SensorTriggerInput extends SensorReportInput {
  revision: number;
  scopeRefs?: readonly string[];
}

export interface SensorReportPayload {
  rootPath: string;
  persistenceId: string;
  report: SensorReport;
}

export interface EvidenceAgentApi {
  triggerSensors: (input: SensorTriggerInput) => Promise<SensorReport>;
  latestReport: (input: SensorReportInput) => Promise<SensorReport | null>;
  onReport: (listener: (payload: SensorReportPayload) => void) => () => void;
}

export type { SensorReport };
