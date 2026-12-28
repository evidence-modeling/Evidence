import type { CaseChecks } from '../src/graders/caseChecks.js';

export default function restoredDraftCases(): {
  description: string;
  vars: {
    request: string;
    material?: string;
    criterion: string;
    checks: CaseChecks;
  };
}[];
