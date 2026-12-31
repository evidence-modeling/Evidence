export { CEL_SYNTAX_VOCABULARY } from './engine/syntaxVocabulary.js';
export {
  compileCelExpression,
  evaluateCelExpression,
  type CompiledCel,
} from './engine/evaluator.js';
export {
  evaluatePreparedRuleExample,
  evaluateRuleOnExample,
  prepareRuleExample,
  type ExampleRuleInputs,
} from './engine/exampleEvaluator.js';

export { celValueToJson, prepareTypedValue } from './values/codec.js';
export { validateTypedValue } from './values/validate.js';

export { type CelCandidate } from './analysis/types.js';
export {
  analyzeCelExpression,
  type CelAnalysis,
  type CelDiagnostic,
} from './analysis/diagnostics.js';
export { analyzeRule } from './analysis/ruleTypeCheck.js';
export {
  aliasFor,
  bindingsForAliases,
  collectCelCandidates,
  derivationRuleOf,
} from './analysis/candidates.js';

export { completionExpressionFor } from './authoring/fulfillmentTemplates.js';
