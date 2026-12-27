import type { SensorReport } from '@evidence/model-core';

import type { StoryReviewFocus } from '@evidence/model-session';
import type { StoryReviewRequest } from '@evidence/model-session/story-review';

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

type GuidedModeling = 'retell' | 'discuss' | 'write' | 'handover';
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
  guidedModeling?: GuidedModeling;
  inquiry?: 'trace';
};

/** Local composer and canvas selection; this is never an Agent tool input. */
export type AgentTurnFocus =
  | InquiryFocus
  | WhatIfFocus
  | {
      kind: 'canvas';
      readOnly?: true;
      storyReviewFocus?: StoryReviewFocus;
      reviewRequest?: StoryReviewRequest;
      reviewExecution?:
        | { kind: 'assumption'; revision: number; previewId: string }
        | { kind: 'dispute'; revision: number };
      reviewDiscussion?: ReviewDiscussion;
      guidedModeling?: GuidedModeling | 'start';
      modelingMaterial?: true;
      rehearsal?: RehearsalScope;
    };

export type {
  StoryReviewComment,
  StoryReviewFocus,
} from '@evidence/model-session';

/** Every diagnostic call carries the project root so main can key its runtimes. */
export interface AgentProjectInput {
  rootPath: string;
}

export interface SensorReportInput extends AgentProjectInput {
  persistenceId: string;
}

export interface SensorTriggerInput extends SensorReportInput {
  revision: number;
  /** Context IDs to completeness-check; omitted means consistency only. */
  scopeRefs?: readonly string[];
}

export interface SensorReportPayload {
  rootPath: string;
  persistenceId: string;
  report: SensorReport;
}

/** Deterministic model diagnostics still available to the renderer. */
export interface EvidenceAgentApi {
  triggerSensors: (input: SensorTriggerInput) => Promise<SensorReport>;
  latestReport: (input: SensorReportInput) => Promise<SensorReport | null>;
  /** Subscribes to deterministic sensor verdicts; returns an unsubscribe. */
  onReport: (listener: (payload: SensorReportPayload) => void) => () => void;
}

export type { SensorReport };
