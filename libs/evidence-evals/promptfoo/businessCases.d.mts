import type { CaseChecks } from '../src/graders/caseChecks.js';

export default function businessCases(): Promise<
  {
    description: string;
    vars: {
      businessCase: string;
      request: string;
      material?: string;
      criterion: string;
      checks?: CaseChecks;
      turns?: string[];
    };
  }[]
>;
