import type { ChangeCommand } from '@evidence/model-core/change-plan';
import type { ModelSession } from '../session/createModelSession.js';

export function applyHostPlan(
  session: ModelSession,
  ...commands: ChangeCommand[]
) {
  return session.applyPlan(
    {
      base: session.version(),
      commands: commands.map((command) => ({
        command,
        origin: { kind: 'ui', action: command.op },
      })),
      reads: [],
      writes: [],
      affectedFlows: [],
      requiredDecisions: [],
    },
    { contexts: 'all', createContexts: true, allowHostCommands: true },
  );
}
