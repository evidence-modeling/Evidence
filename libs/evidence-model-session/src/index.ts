export {
  describeSelectionContext,
  matchesCanvasFocus,
  selectedEntityDetails,
  selectionOperators,
  type SelectionOperator,
} from './selection/selectionContext.js';
export { ModelMutationError } from './mutations/errors.js';
export { MODEL_OPERATOR_NAMES, modelOperatorLabel } from './operatorLabels.js';
export type {
  ModelOperatorName,
  OperatorCommand,
} from './operators/registry.js';
export type {
  MaintainReads,
  PreparedChange,
} from './execution/executeDraft.js';
export type { DocumentChanges } from './session/documentChanges.js';
export { createReadStorySynthesizer } from './operators/readStorySynthesizer.js';
export {
  operatorDiagnosticOf,
  type OperatorDiagnostic,
} from './operators/operatorDiagnostics.js';
export {
  prepareCommittedTransaction,
  type CommittedOperatorTransaction,
  type ExternalOperatorSource,
  type ModelPatchRequest,
  type ModelTransaction,
  type OperatorSource,
} from './session/transactions.js';
export {
  primaryNodeIdOf,
  selectedNodeIdsOf,
  selectedEdgeIdOf,
} from './session/types.js';
export { applyModelPatches } from './session/jsonPatches.js';
export type { PlanResult } from './session/changePlan.js';
export type { ModelSelection, ModelSessionEvent } from './session/types.js';

export {
  createModelSession,
  type ModelSession,
  type PreparedPlan,
  type TurnCheckpoint,
} from './session/createModelSession.js';
export {
  StoryReviewFocusSchema,
  type StoryReviewComment,
  type StoryReviewFocus,
} from './selection/storyReviewFocus.js';

export {
  analyzeStoryDeleteImpact,
  type StoryDeleteOptions,
} from './mutations/storyCascadeGc.js';

export { EntityRefSchema } from '@evidence/model-core/host-inputs';
export {
  findEntityByRef,
  resolveEntityInDraft,
} from './mutations/resolveRef.js';
export * from './session/editorProjection.js';
