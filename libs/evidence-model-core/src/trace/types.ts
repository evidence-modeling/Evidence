import { z } from 'zod';
import type {
  StoryForkAnchor,
  StoryPrerequisite,
  StoryKind,
  StoryProvenance,
} from '@evidence/schema';
import type {
  StoryFactOrigin,
  StoryCallFrame,
} from '../queries/storyLineage.js';
import type { StoryWorkObjectKind } from '../queries/storyWorkObject.js';

import type {
  FlowGapSlot,
  FlowPrefixProgress,
  FlowStepStatus,
} from '../story/flowProgress.js';
import type { StoryBusinessChange } from '../story/types.js';

const locationId = z.string().min(1);

export const storyStepLocationSchema = z.strictObject({
  snapshot: z.strictObject({ modelId: locationId, modelDigest: locationId }),
  flowId: locationId,
  stepKey: locationId,
  storyId: locationId,
  authorStepRef: locationId,
  sourceKind: z.enum([
    'local',
    'prerequisite',
    'fork_prefix',
    'delegated',
    'structural',
    'read',
  ]),
});
export type StoryStepLocation = z.infer<typeof storyStepLocationSchema>;

export interface StepFingerprintInput {
  readonly objectRef: string;
  readonly entityKind: StoryWorkObjectKind;
  readonly actorRef: string;
  readonly activity: string;
  readonly targetActorRef?: string;
  readonly asOf?: string;
  readonly basedOn: readonly string[];
  readonly values: Readonly<Record<string, unknown>>;
  readonly derivedAssertions?: Readonly<Record<string, unknown>>;
}

interface StoryReceiptSourceTrace {
  readonly ref: string;
  readonly entityRef: string;
  readonly attribute: string;
}

export type StoryReceiptFieldTrace =
  | { readonly kind: 'reference'; readonly source: StoryReceiptSourceTrace }
  | {
      readonly kind: 'derivation';
      readonly ruleRef: string;
      readonly expressionKey?: string;
      readonly operands: readonly (StoryReceiptSourceTrace & {
        readonly binding: string;
        readonly value: unknown;
        readonly included?: boolean;
      })[];
    };

export interface FlowStepTrace extends StepFingerprintInput {
  readonly storyId: string;
  readonly stepId: string;
  readonly alias?: string;
  readonly ref: string;
  readonly origin: StoryFactOrigin;
  readonly provenance?: StoryProvenance;
  readonly prerequisiteAlias?: string;
  readonly instanceLabel?: string;
  readonly actorInstanceName?: string;
  readonly recipientInstanceName?: string;
  readonly sequence: number;
  readonly callStack?: readonly StoryCallFrame[];
  /** This occurrence was expanded from an authored scene reference. */
  readonly referenceCall?: true;
  readonly stepHash: string;
  readonly entityLabel: string;
  readonly contextRef?: string;
  readonly responsibleRoleRef?: string;
  readonly narration?: string;
  readonly acceptanceStatus?: FlowStepStatus;
  readonly businessChanges?: readonly StoryBusinessChange[];
  readonly receiptFields?: Readonly<Record<string, StoryReceiptFieldTrace>>;
  readonly gaps: readonly string[];
}

export interface FlowFixtureTrace {
  readonly storyId: string;
  readonly fixtureId: string;
  readonly ref: string;
  readonly origin: StoryFactOrigin;
  readonly provenance?: StoryProvenance;
  readonly prerequisiteAlias?: string;
  readonly objectRef: string;
  readonly entityLabel: string;
  readonly dependsOn: readonly string[];
  readonly values: Readonly<Record<string, unknown>>;
}

export interface EntityStoryRef {
  readonly flowId: string;
  readonly title: string;
  readonly sequence: number;
  readonly stepNumber: number;
  readonly stepId: string;
  readonly composed?: true;
}

export interface FlowScenarioTrace {
  readonly flowId: string;
  readonly flowTitle: string;
  readonly kind: StoryKind;
  readonly source?: 'structural' | 'authored';
  readonly provenance?: StoryProvenance;
  readonly composed?: true;
  readonly exception?: true;
  readonly fragment?: true;
  readonly prefixProgress?: FlowPrefixProgress;
  readonly gapSlots?: readonly FlowGapSlot[];
  readonly primaryContextRef?: string;
  readonly prerequisites?: readonly StoryPrerequisite[];
  readonly forkedFrom?: StoryForkAnchor;
  readonly involvedContextRefs: readonly string[];
  readonly involvedRoleRefs: readonly string[];
  readonly fixtures: readonly FlowFixtureTrace[];
  readonly steps: readonly FlowStepTrace[];
  readonly traceDigest: string;
}
