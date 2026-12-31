export {
  rehearseAggregate,
  type AggregateRehearsalEvent,
} from './scenario/aggregateScenario.js';
export {
  rehearseStory,
  rehearsePlan,
  type StoryRehearsal,
  type StoryRehearsalGap,
  type StoryRehearsalOptions,
  type StoryRehearsalResult,
} from './scenario/rehearseStory.js';
export type { RehearsalSeed } from './scenario/offlineStorySession.js';
export {
  createAggregateRuntime,
  prepareAggregateRuntime,
  type AggregateCommand,
  type AggregateReader,
  type DeliveryWrite,
  type AggregateResult,
} from './runtime/aggregateRuntime.js';
export {
  buildRouteAddresses,
  type RouteAddress,
  type DeliveryBreachBranch,
  type DeliveryRouteMethod,
} from './delivery/routeAddressing.js';
export {
  channelSigningRoles,
  signingEvidenceRef,
} from './delivery/channelSigning.js';
export {
  indexStoryRoutes,
  selectStepRoute,
} from './delivery/storyRouteSelection.js';
export {
  createSegmentAllocator,
  createEntitySegmentAllocator,
  pluralSegmentOf,
  rawSegmentOf,
} from './delivery/segments.js';
export {
  fieldFor,
  subjectField,
  type DeliveryField,
} from './delivery/fieldOrigin.js';
export * from './delivery/capabilities.js';
export {
  createFulfillmentRuntime,
  prepareFulfillmentRuntime,
} from './runtime/fulfillmentRuntime.js';
export type * from './runtime/types.js';
export {
  parseResponsePath,
  readResponseField,
  readResponsePath,
} from './scenario/responsePath.js';
export * from './scenario/capabilityExamples.js';
export { evaluateGraphScenario } from './scenario/graphScenario.js';
export {
  evaluateScenario,
  type ScenarioEvaluation,
} from './scenario/scenarioStudio.js';
export {
  createInteractiveScenarioSession,
  exampleInputs,
} from './scenario/storyReplay.js';
export { deriveValues as deriveExampleValues } from '@evidence/model-core';

export {
  buildDeterministicWhatIfTriggers,
  evaluateWhatIfTrigger,
  type WhatIfTrigger,
  type WhatIfTriggerEvaluation,
  type WhatIfTriggerCategory,
} from './whatIf/whatIfTriggers.js';
export { sceneSimulation } from './whatIf/sceneSimulation.js';
export { evaluateStructuralWhatIf } from './whatIf/structuralWhatIf.js';
export {
  createWhatIfScenario,
  type WhatIfAttempt,
  WhatIfDispatchError,
  type WhatIfCompletionGap,
  type WhatIfExpectedItem,
  type WhatIfHypothesis,
  type WhatIfTraceInput,
} from './whatIf/whatIfScenario.js';
export {
  buildWhatIfFocusContext,
  type WhatIfFocusContext,
} from './whatIf/whatIfFocusContext.js';
export { resolveWhatIfRequestTarget } from './whatIf/whatIfRequestTarget.js';
export type { WhatIfContractContext } from './whatIf/whatIfContractContext.js';

export {
  detectStoryDrift,
  type StoryDriftItem,
  type StoryDriftReason,
} from './diff/storyDrift.js';
export { derivationDiagnostics } from './diff/storyRuleDrift.js';
