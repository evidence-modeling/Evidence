import type { AssertionValueFunctionContext } from 'promptfoo';
import { z } from 'zod';
import {
  reviewIssues,
  type ReviewEvidence,
} from '../graders/reviewAssertions.js';
import { liveReviewCaseIds } from '../localRegression/reviewCases.js';

const liveCaseId = z.enum(liveReviewCaseIds);

/** @public Promptfoo assertion over the actual workbench, not the reply text. */
export default function reviewAssert(
  _output: unknown,
  {
    vars,
    providerResponse,
  }: Pick<AssertionValueFunctionContext, 'vars' | 'providerResponse'>,
) {
  const id = liveCaseId.safeParse(vars.reviewCase);
  const evidence = providerResponse?.metadata?.review as
    | ReviewEvidence
    | undefined;
  if (
    !id.success ||
    !evidence?.before?.document ||
    !evidence.after?.document ||
    !Array.isArray(evidence.events)
  )
    return {
      pass: false,
      score: 0,
      reason: 'Missing persisted review evidence',
    };
  const failures = reviewIssues(id.data, evidence);
  const pass = failures.length === 0;
  return {
    pass,
    score: Number(pass),
    reason: pass ? 'Persisted review behavior verified' : failures.join('; '),
  };
}
