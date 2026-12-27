import type { ReplayFinding } from './replayPrefix.js';

type Verdict = 'pass' | 'fail' | 'missing' | 'uncertain';
export type CheckResult = {
  checkId: string;
  verdict: Verdict;
  evidenceRef: string;
  reason: string;
  toolChoice?: { preferred: string; actual: string | null };
};

export interface SensorEvidence {
  failures: string[];
  evidenceChecks: CheckResult[];
  record(
    checkId: string,
    path: string,
    verdict?: Exclude<Verdict, 'pass'>,
    toolChoice?: CheckResult['toolChoice'],
  ): void;
  recordFindings(
    checkId: string,
    path: string,
    findings: ReplayFinding[],
  ): void;
}

export function createSensorEvidence(): SensorEvidence {
  const failures: string[] = [];
  const evidenceChecks: CheckResult[] = [];
  let checked = 0;
  function record(
    checkId: string,
    path: string,
    verdict: Exclude<Verdict, 'pass'> = 'fail',
    toolChoice?: CheckResult['toolChoice'],
  ) {
    const failed = checked < failures.length;
    const reason = failed ? failures.slice(checked).join('; ') : '';
    checked = failures.length;
    evidenceChecks.push({
      checkId,
      verdict: failed ? verdict : 'pass',
      evidenceRef: path.startsWith('../')
        ? '#/response/' + path.slice(3)
        : '#/response/metadata/' + path,
      reason: reason || 'Verified',
      ...(toolChoice && { toolChoice }),
    });
  }
  function recordFindings(
    checkId: string,
    path: string,
    findings: ReplayFinding[],
  ) {
    for (const { reason } of findings) failures.push(reason);
    const verdict = findings.some((item) => item.verdict === 'fail')
      ? 'fail'
      : findings.some((item) => item.verdict === 'uncertain')
        ? 'uncertain'
        : 'missing';
    record(checkId, path, verdict);
  }
  return { failures, evidenceChecks, record, recordFindings };
}
