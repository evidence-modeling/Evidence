export { evidenceStageOf, lifecycleStageOf } from './model/lifecycle.js';
export {
  KEY_DATA_SOURCE_LABELS,
  classifyKeyDataSource,
  isKeyDataDecisionOwed,
  type KeyDataSourceKind,
} from './keyData/keyDataSource.js';
export {
  rawSegmentOf,
  pluralSegmentOf,
  aggregateCollectionName,
} from './model/domainSegments.js';
export {
  aggregatePaths,
  rootedAggregatePaths,
} from './model/aggregatePaths.js';
export { aggregateTree, type AggregateNode } from './model/aggregateTree.js';
export { deliveryIssue, type DeliveryFact } from './model/delivery.js';
export {
  participantWrites,
  expandWriteRoles,
  hasParticipantWrite,
  resolveParticipantAccess,
  participantAccessRefs,
  bindParticipantAccess,
  decideParticipantRead,
} from './model/participantAccess.js';
export {
  sliceDocumentByContext,
  summarizeDomainModel,
} from './model/contextSlice.js';
export {
  expectedStoryRejectionStatus,
  isEvidenceCreation,
  isStoryNavigationRead,
  resolveOperationSemantics,
  tryResolveOperationSemantics,
  storyOperation,
  type ResolvedOperation,
  type ResolvedOperationStep,
} from './story/operationSemantics.js';
export {
  EvidenceStorySchema,
  StoryStepASTSchema,
  type StoryStepAST,
  type EvidenceStory,
} from './story/programs/evidence.js';
export type { StoryInputSlot } from './story/programs/fields.js';
export { isQuery, resolveStoryReadKind } from './story/queryOperation.js';
export {
  QueryProgramSchema,
  QueryOperationSchema,
  type QueryProgram,
  type QueryOperation,
} from './story/programs/query.js';
export {
  ResourceProgramSchema,
  ResourceOperationSchema,
  DomainOperationSchema,
  type DomainOperation,
  type ResourceOperation,
  type ResourceProgram,
} from './story/programs/resource.js';
export { StorySourceProjectionError } from './story/storySourceProjectionError.js';
export { applyStoryCatalog, authoredStories } from './story/storyCatalog.js';
export {
  type CompositionPlan,
  isGeneratedStoryComposition,
  storyCompositions,
  replaceStoryCompositions,
  upsertStoryComposition,
} from './story/storyComposition.js';
export {
  selectStoryPlans,
  type StoryPlanSelection,
} from './story/selectStoryPlans.js';
export {
  assertAuthoredStoryLinks,
  evidenceStories,
  operationDependencies,
  resourcePrograms,
  queryPrograms,
} from './story/operationFacts.js';
export {
  storyTarget,
  storyPlanTarget,
  storyExecutionPlan,
  storyExecutionPlans,
  type StoryExecutionPlan,
  type StoryExecutionRow,
} from './story/executionPlan.js';
export {
  StoryProgramError,
  type PlannedLineage,
} from './story/executionProgram.js';
export { traceReceiptDerivation } from './story/storyReceiptRuleTrace.js';
export { storyScenarioStep } from './story/storyScenarioStep.js';
export { projectRehearsalFacts } from './trace/rehearsalFacts.js';
export {
  indexStoryBindings,
  storyEvidenceEdges,
  storyEvidenceLocation,
  storyReferenceIssues,
  type StoryBindingDiagnostic,
  type StoryEvidenceEdge,
  type StoryEvidenceLocation,
  type StoryReferenceIssue,
} from './trace/storyBindings.js';
export { storyStepInstanceId } from './trace/storyStepInstanceId.js';
export { nearestSourceFact } from './trace/storyLocations.js';
export {
  deriveContextMapGraph,
  orderContractContexts,
  type OrderedContractContext,
} from './model/contextMap.js';
export { stableTopologicalOrder } from './model/topologicalOrder.js';

export { analyzeEntityFocusFacts } from './derive/entityFocusFacts.js';
export {
  createDomainGraph,
  type DomainGraph,
  type FulfillmentDefinition,
} from './model/graph.js';
export {
  HEALTH_DIMENSIONS,
  inspectModelHealth,
  type ModelHealthIssue,
} from './model/modelHealth.js';
export { sameBreachDecision } from './model/ruleDecision.js';
export { negativeCoverageGaps } from './model/negativeCoverage.js';
export {
  deriveBusinessQuestions,
  coveredFulfillmentException,
  type BusinessQuestion,
  type BusinessQuestionStep,
} from './model/businessQuestions.js';
export {
  discoveryKey,
  selectDiscovery,
  type DiscoveryCandidate,
  type DiscoveryLocation,
} from './model/discovery.js';

export * from './model/graphCapabilities.js';
export { diffDomainModels, type ModelDiff } from './diff/modelDiff.js';

export {
  buildKeyDataLedger,
  keyDataEntryOf,
  type KeyDataEntry,
} from './keyData/keyDataLedger.js';

export {
  isIgnoredModelPathSegment,
  isModelInputPath,
  MODEL_MANIFEST_PATH,
  MODEL_NON_SOURCE_TREES,
  MODEL_SOURCE_TREES,
  MODEL_SOURCE_TREE_BY_TYPE,
  modelSourcePaths,
  parseModelSourceFiles,
  parseSourceDocument,
  serializeDomainModel,
  stringifyModelJson,
  type ModelSourceFile,
  type ModelSourceIssue,
  type ModelSourceParseResult,
} from './adapters/modelSourceFiles.js';

export {
  planEvidenceLineage,
  resolveStoryTraces,
  resolveStorySteps,
  resolveStoryFixtures,
  resolveStory,
  resolveComposition,
  computeStepHash,
  storyReferenceOrigin,
  storyReplaySource,
  simulationRefs,
  type ResolvedStoryStep,
  type ResolvedStoryFixture,
  type ResolvedStoryLineage,
} from './trace/storyResolver.js';
export {
  buildForkTreeGroups,
  buildStoryFlowGroups,
  directForksOf,
  resolveModeledBreachOutcomes,
  storyStepRole,
  type ForkableStory,
  type ForkTreeNode,
  type ForkTreeGroup,
  type StoryFlowGroup,
  type FlattenedBreachStory,
  type FlowSegmentRole,
} from './trace/storyTree.js';
export type {
  FlowFixtureTrace,
  FlowScenarioTrace,
  StoryStepLocation,
  EntityStoryRef,
  FlowStepTrace,
} from './trace/types.js';
export {
  previewCompositionStep,
  type CompositionRulePreview,
  type CompositionStepPreview,
} from './trace/compositionPreview.js';
export {
  formatBusinessQuantity,
  formatBusinessTimestamp,
} from './trace/businessQuantity.js';
export {
  collectBlockedStorySteps,
  whatIfRulesForStep,
} from './trace/whatIfRules.js';
export {
  createStoryIndex,
  projectModelStories,
  projectStoryFacts,
  storyActKeyOf,
  type StoryIndex,
  type StoryProjectionResult,
} from './story/flowStoryProjector.js';
export {
  analyzeStoryFlows,
  applyStoryAnalysis,
  type StoryFlowAnalysis,
} from './story/storyAnalysis.js';
export {
  collectStepSupportingContext,
  type StepSupportingContext,
} from './story/storyNarrationContext.js';
export {
  businessTextValue,
  receiptCalculation,
  receiptFieldValue,
} from './story/storyDocument.js';
export { occurrenceScene } from './story/occurrenceScene.js';
export {
  projectStoryReading,
  projectStoryReceipts,
  storyReadingRows,
  storyReadingLines,
  type StoryReadingSource,
  type StoryReadingLine,
  type StoryReadingItem,
} from './story/storyReadingProjection.js';
export {
  computeStoryProjectionDiff,
  storyProjectionStepKey,
  type StoryProjectionDiff,
  type StoryStepDiff,
} from './story/storyProjectionDiff.js';
export {
  executeStoryRowsSync,
  type StoryExecutionInstance,
  type StoryRejection,
  type StoryOperationContext,
  type StoryOperationResult,
  type StoryOperationHandler,
} from './story/executeStoryRows.js';
export { storyRoleLabel } from './story/storyRoleLabel.js';
export {
  createStoryReceiptTrace,
  type StoryReceiptTraceDirection,
  type StoryReceiptTraceEntry,
} from './story/storyReceiptTrace.js';
export {
  summarizeStoryReceipt,
  summarizeStoryReceiptFields,
} from './story/storyReceiptSummary.js';
export { synthesizeStructuralFlows } from './trace/structuralWalkthrough.js';
export {
  rehearsalPrefixPrompt,
  rehearsalRangeOf,
  type FlowGapCategory,
  type FlowGapSlot,
  type FlowGapKind,
  type FlowPrefixProgress,
  type FlowReadinessInput,
} from './story/flowProgress.js';
export { describeStoryExpectation } from './story/storyExpectation.js';
export type {
  StoryProjection,
  StoryActSummary,
  CausalPrerequisite,
  DocumentCardField,
  DocumentCardFieldEmphasis,
  DocumentCardFieldOrigin,
  DomainActivity,
  NextStepExpectation,
  StoryDocumentCard,
  StoryFieldHop,
  StoryBusinessChange,
  StoryStateChangeObservation,
  StoryFulfillmentRequest,
  StoryNarrativeText,
  StoryPartyRef,
  StoryPrerequisiteFacts,
  StoryRole,
  StoryRoleRef,
  StoryReceiptDerivation,
  StoryReceiptOperand,
  StoryReceiptSource,
  StoryScene,
} from './story/types.js';

export {
  compiledDocument,
  type CompiledModelDocument,
} from './model/compiledDocument.js';

export {
  analyzeTraceability,
  extractRuleAttributeAccesses,
  resolveRuleFieldReads,
  ruleReadsClock,
  type TraceabilityDocument,
} from './validation/traceability.js';

export {
  buildFmCheckReport,
  evaluateFmCheckContract,
  evaluateModelCheck,
  modelCheckOf,
  type FmCheckReport,
} from './validation/fmCheck.js';
export {
  modelCheckSchema,
  modelCheckEvaluationSchema,
  readModelCheck,
  readModelCheckEvaluation,
  generateModelCheckSchema,
  generateModelCheckEvaluationSchema,
  type ModelCheck,
  type ModelCheckEvaluation,
} from './validation/fmCheckSchema.js';

export {
  generateSemanticResultSchema,
  readSemanticResult,
  readSemanticTermKey,
  semanticFieldSourceOf,
  semanticQueryOf,
  semanticResultSchema,
  semanticTermKey,
  semanticTermEntityIds,
  semanticTermSchema,
  type SemanticResult,
  type SemanticMatch,
  type SemanticFieldSource,
  type SemanticTerm,
} from './model/semanticResult.js';
export { storyStepLocationSchema } from './trace/types.js';
export { storyIssueLocation } from './validation/storyIssueLocation.js';
export { digestOf } from './validation/modelDigest.js';

export {
  fmCheckIssues,
  keyDataSummaryOf,
  stageGateSummaryOf,
  finalizeSensorReport,
  buildSensorReport,
  type SensorSeverity,
  type SensorSource,
  type SensorIssue,
  type KeyDataDecision,
  type KeyDataSummary,
  type StageGateSummary,
  type ApiCoverageSummary,
  type SensorReport,
  type FmCheckIssuesInput,
  type KeyDataAuditReport,
  type StageGateReport,
} from './diagnostics/sensorReport.js';
export {
  splitSensorIssueTarget,
  sensorOperationKey,
  indexSensorIssues,
  createDiagnosticIndex,
  type DiagnosticStatus,
  type DiagnosticIndex,
} from './diagnostics/diagnosticIndex.js';

export {
  deriveValues,
  executeRule,
  matchesRuleBinding,
  resolveRuleBindings,
  type RuleEvaluationContext,
  RuleBindingError,
  type RuleExecutionOutcome,
  type RuleFact,
} from './trace/ruleEvaluation.js';

export * from './story/storyReview.js';

export { businessCatalog } from './archetypes/catalog.js';
export { businessPresets } from './archetypes/presets.js';
export { isDeniedBusinessMention } from './archetypes/signals.js';
export {
  matchBusinessArchetype,
  matchBusinessPatterns,
} from './archetypes/businessArchetypes.js';

export {
  projectBoundaryIndependence,
  zoomableContextForStep,
  type BoundaryIndependence,
} from './projection/boundaryIndependence.js';
export {
  alignStoryVariations,
  variationExamples,
  type VariationAlignmentRow,
} from './projection/variationAlignment.js';
export {
  analyzeBusinessVariations,
  classifyBusinessVariations,
  type BusinessRoleSignal,
  type BusinessVariationAnalysis,
  type BusinessVariationFinding,
  type BusinessVariationFocus,
  type BusinessVariationReference,
  type SelectedFulfillmentRoute,
} from './projection/businessVariations.js';
export { auditUnpairedRequests } from './validation/lintRules.js';

export {
  projectGlossary,
  traceGlossaryImpact,
  type GlossaryField,
  type GlossaryImpact,
  type GlossaryObject,
  type GlossaryProjection,
  type GlossaryRule,
  type GlossaryTerm,
} from './model/glossaryTerms.js';
export {
  createWorkspaceSearchRecords,
  indexGlossaryDiagnostics,
  indexGlossaryOccurrences,
  indexGlossaryRoutes,
  type GlossaryOccurrence,
  type GlossaryRoute,
  type GlossaryRouteIndex,
  type GlossaryRouteRecord,
  type GlossaryStoryIndex,
  type WorkspaceSearchRecords,
} from './trace/glossaryOccurrences.js';
export {
  indexStoryEntitySteps,
  indexStoryFlowSteps,
  indexStorySteps,
  matchesStoryLocation,
  queryRoute,
  storyEntityOccurrences,
  storyLocationKey,
  storyStepLocation,
  uniqueMatch,
} from './trace/storyLocations.js';

export {
  projectVariationComparison,
  variationRouteBindings,
  type VariationComparisonClass,
  type VariationComparisonField,
  type VariationComparisonRow,
} from './projection/variationComparison.js';

export { createQueryResolver } from './queries/querySources.js';
export {
  domainHierarchy,
  indexAggregateOwnerParties,
  indexDomainHierarchies,
  rootedAggregateRefs,
  type DomainHierarchy,
} from './queries/domainHierarchy.js';
export { isDomainParticipant } from './queries/domainParticipant.js';
export {
  checkRepresentation,
  type RepresentationDecision,
  type RepresentationRequest,
} from './queries/representation.js';
export {
  channelEntryHost,
  channelParticipantReferences,
  channelSubjectInputs,
  type ChannelSubjectInput,
  isChannelEvidence,
  isNegotiationReference,
} from './queries/channelNegotiation.js';
export {
  buildStoryDependencyGraph,
  deriveStoryStepInputs,
  storyStepObservations,
  storyCapabilitySource,
  copyObservedCapabilityAliases,
  validateStoryStepValues,
  type StoryStepInput,
  type StoryStepObservation,
  type StoryStepValueIssue,
  storyLineage,
  storyLineageFixtures,
  type StoryFactOrigin,
  type StoryCallFrame,
  storyLineageSteps,
  storyRehearsalValues,
} from './queries/storyLineage.js';
export {
  isStoryEvidenceSlot,
  isStoryWorkObject,
  listStoryWorkObjects,
  type StoryWorkObjectEntity,
  type StoryWorkObjectKind,
} from './queries/storyWorkObject.js';

export {
  resolveCompositionLineage,
  CompositionLineageError,
} from './queries/compositionLineage.js';

export {
  DomainModelDocumentSchema,
  assertValidDomainModel,
  strictValidateDomainModel,
} from './validation/strictValidate.js';
export {
  DomainModelValidationError,
  type ValidationCode,
  type ValidationResult,
} from './validation/errors.js';
export {
  entityPlacementIssues,
  isAllowedRoleContext,
  type EntityPlacementIssue,
} from './validation/validateEntity.js';
export {
  contractSourceIssue,
  validateAttributeSource,
} from './validation/validateAttributeSource.js';
export {
  isAllowedPlaysRoleEndpoints,
  isAllowedReferenceEndpoints,
  isAllowedSignsEndpoints,
  referenceConstraintIssues,
  signingContextsOf,
} from './validation/validateRelationship.js';
export { ruleTriggerIssues } from './validation/validateRuleTrigger.js';

export {
  isProjectTemplateId,
  starterModelAssetNames,
  starterModelTemplates,
  type ProjectTemplateId,
  type ProjectTemplateMeta,
} from './starterModelRegistry.js';
