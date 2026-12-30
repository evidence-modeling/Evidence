import {
  deriveBusinessQuestions,
  type BusinessQuestion,
  type DomainGraph,
} from '@evidence/model-core';

export type WorkbenchBusinessQuestion = Omit<BusinessQuestion, 'code'> & {
  shortQuestion: string;
};

export function deriveWorkbenchBusinessQuestions(
  graph: DomainGraph,
): WorkbenchBusinessQuestion[] {
  return deriveBusinessQuestions(graph).map((item) => ({
    ...item,
    shortQuestion: item.question,
  }));
}
