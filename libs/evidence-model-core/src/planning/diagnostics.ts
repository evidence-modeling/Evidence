import type { CommandOrigin, PlanDiagnostic } from '../changePlan.js';
export class PlanBuildError extends Error {
  constructor(
    readonly diagnostic: PlanDiagnostic,
    readonly needsFacts = false,
  ) {
    super(diagnostic.message);
  }
}
export function reject(
  origin: CommandOrigin | undefined,
  code: string,
  message: string,
  candidates?: string[],
  needsFacts = false,
): never {
  throw new PlanBuildError(
    {
      ...(origin && { origin }),
      code,
      message,
      ...(candidates?.length && { candidates }),
    },
    needsFacts,
  );
}
