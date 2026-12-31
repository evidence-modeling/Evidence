import type {
  WhatIfTrigger,
  WhatIfTriggerEvaluation,
  StoryRehearsal,
} from '@evidence/fulfillment';
import type {
  StoryProjection,
  CompositionStepPreview,
  StoryProjectionResult,
} from '@evidence/model-core';
import type {
  BusinessCounterexample,
  BusinessExpectation,
  BusinessRegressionResult,
  Params,
  SaveBusinessCounterexample,
} from '@evidence/protocol';
import type { ModelingResponse } from '@evidence/protocol/modeling';
import type { WorkspaceRevisionQuery } from './ipc.js';
import type { StoryReadinessReport } from '@evidence/acceptance-compiler';
import type { LiveDeliveryPreview } from './delivery.js';

export type {
  StoryRehearsal,
  BusinessCounterexample,
  WhatIfTriggerEvaluation,
  BusinessExpectation,
  BusinessRegressionResult,
};

export type StoryReviewBaseline = Params<'story.reviewChanges'>['baseline'];

type StoryReviewReadiness =
  | { kind: 'ready'; flows: readonly StoryReadinessReport[] }
  | { kind: 'unavailable'; message: string };

export interface StoryChangeReviewResult {
  readiness?: { before: StoryReviewReadiness; after: StoryReviewReadiness };
  receipts?: readonly {
    flowId: string;
    stepRef: string;
    entityRef: string;
    fields: readonly { name: string; before?: unknown; after?: unknown }[];
  }[];
  contract:
    | { kind: 'compared'; diff: NonNullable<LiveDeliveryPreview['diff']> }
    | { kind: 'unavailable'; message: string };
}

export interface StoryReadInput extends WorkspaceRevisionQuery {
  readonly flowId: string;
}

export type StoryProjectResult = Readonly<StoryProjectionResult>;

export interface Comparison {
  before?: StoryProjection;
  after?: StoryProjection;
}
export interface StoryStepInput extends StoryReadInput {
  readonly stepRef: string;
}
export type ScenarioChange = NonNullable<
  Params<'story.rehearse'>['changes']
>[number];
export type ScenarioRun = Extract<
  ModelingResponse,
  { mode: 'replay' | 'what_if' } | { status: 'denied' | 'stale' }
>;

export interface EvidenceStoryApi {
  rehearse(
    input: WorkspaceRevisionQuery &
      Pick<Params<'story.rehearse'>, 'flowId' | 'changes'>,
  ): Promise<ScenarioRun>;
  verify(
    input: StoryReadInput & { through?: string; omit?: string[] },
  ): Promise<StoryRehearsal>;
  compare(
    input: StoryReadInput & { variantId?: string; checkpointId?: string },
  ): Promise<Comparison>;
  reviewChanges(
    input: WorkspaceRevisionQuery & { baseline: StoryReviewBaseline },
  ): Promise<StoryChangeReviewResult>;
  step(input: StoryStepInput): Promise<{
    preview: CompositionStepPreview;
    triggers: readonly WhatIfTrigger[];
  }>;
  simulate(input: StoryStepInput & { triggerId: string }): Promise<{
    evaluation: WhatIfTriggerEvaluation;
  }>;
  counterexamples(
    input: WorkspaceRevisionQuery,
  ): Promise<BusinessCounterexample[]>;
  saveCounterexample(
    input: WorkspaceRevisionQuery & SaveBusinessCounterexample,
  ): Promise<BusinessCounterexample>;
  runCounterexamples(
    input: WorkspaceRevisionQuery & { id?: string },
  ): Promise<BusinessRegressionResult[]>;

  read(input: StoryReadInput): Promise<StoryProjectResult>;
}
