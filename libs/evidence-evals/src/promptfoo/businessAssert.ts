import type { AssertionValueFunctionContext, GradingResult } from 'promptfoo';
import { businessId, businessIssues } from '../graders/businessMatrix.js';
import { revisionIssues } from '../graders/revisionMatrix.js';
import { revisionId, type RevisionEvidence } from './businessRevision.js';
import type { EvidenceMetadata } from './evidenceProvider.js';
import sensorAssert from './sensorAssert.js';

/** @public Promptfoo assertion: no use of assistant output, prompts or criteria. */
export default function businessAssert(
  _output: unknown,
  context: Pick<AssertionValueFunctionContext, 'vars' | 'providerResponse'>,
): GradingResult {
  const metadata = context.providerResponse?.metadata;
  const { businessCase, checks } = context.vars;
  const revision = revisionId.safeParse(businessCase);
  try {
    let issues: string[];
    if (revision.success) {
      if (!Array.isArray(metadata?.revisions))
        throw Error('Missing revision history');
      issues = revisionIssues(
        revision.data,
        metadata.revisions as RevisionEvidence[],
      );
    } else {
      const id = businessId.parse(businessCase);
      if (
        !metadata?.modeling ||
        !metadata.finalDocument ||
        !checks ||
        typeof checks !== 'object' ||
        !('directSave' in checks) ||
        checks.directSave !== true
      )
        throw Error('Missing saved trial');
      const sensors = sensorAssert(undefined, context);
      if (!sensors.pass) return sensors;
      issues = businessIssues(id, (metadata as EvidenceMetadata).finalDocument);
    }
    return {
      pass: !issues.length,
      score: Number(!issues.length),
      reason:
        issues.join('; ') ||
        `${businessCase}: verified saved model and rehearsal`,
    };
  } catch (error) {
    return {
      pass: false,
      score: 0,
      reason: `Cannot verify stored evidence: ${String(error)}`,
    };
  }
}
