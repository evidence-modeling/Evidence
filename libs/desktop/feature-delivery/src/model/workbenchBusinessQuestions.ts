import {
  deriveBusinessQuestions,
  type BusinessQuestion,
  type DomainGraph,
} from '@evidence/model-core';

export type WorkbenchBusinessQuestion = Omit<BusinessQuestion, 'code'> & {
  shortQuestion: string;
  source?: {
    gapKind: string;
    expected?: unknown;
    field?: string;
    ruleId?: string;
    duplicates: readonly string[];
  };
};

export function deriveWorkbenchBusinessQuestions(
  graph: DomainGraph,
): WorkbenchBusinessQuestion[] {
  return deriveBusinessQuestions(graph).map((item) => ({
    ...item,
    shortQuestion: item.question,
  }));
}
