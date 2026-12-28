import type { Diagnostic, Position } from '@evidence/language';
import type { CommandOrigin } from '@evidence/model-core/change-plan';
import { PlanBuildError } from '@evidence/model-core/planning';
export function origin({ line, column }: Position): CommandOrigin {
  return { kind: 'eml', line, column };
}
export function reject(
  pos: Position,
  code: string,
  message: string,
  candidates?: string[],
  needsFacts = false,
): never {
  throw new PlanBuildError(
    {
      origin: origin(pos),
      code,
      message,
      ...(candidates?.length && { candidates }),
    },
    needsFacts,
  );
}
export function diagnosticOf(error: PlanBuildError): Diagnostic {
  const { origin, ...detail } = error.diagnostic;
  if (!origin) return { line: 1, column: 1, ...detail };
  if (origin.kind !== 'eml') throw error;
  return { line: origin.line, column: origin.column, ...detail };
}
