import {
  entryAt,
  readRegularFile,
  resolveWorkspaceDirectory,
} from '@evidence/model-io';
import path from 'node:path';
import type { StoryExecutionInputs } from '@evidence/acceptance-compiler';
import { equalJsonData } from '@evidence/schema';

/** Local host input, never discovered in a project, accepted over RPC or used for HTTP access. */
export function simulationReadPolicy(
  root: string,
): StoryExecutionInputs['authorizeEntitlement'] {
  const file = process.env.EVIDENCE_SIMULATION_READ_GRANT;
  if (!file || !path.isAbsolute(file)) return;
  const workspace = resolveWorkspaceDirectory(root);
  return ({ simulation, actorRef, actor, target, entitlement }) => {
    if (!simulation) return false;
    const stat = entryAt(file);
    if (!stat?.isFile() || stat.nlink !== 1) return false;
    const parent = resolveWorkspaceDirectory(path.dirname(file));
    const relative = path.relative(workspace, parent);
    if (relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative))
      return false;
    const bytes = readRegularFile(path.join(parent, path.basename(file)));
    if (!bytes) return false;
    let grant: unknown;
    try {
      grant = JSON.parse(bytes.toString('utf8'));
    } catch (error) {
      if (error instanceof SyntaxError) return false;
      throw error;
    }
    return equalJsonData(grant, {
      workspace,
      ...simulation,
      actorRef,
      actor,
      target,
      entitlement,
    });
  };
}
