import { dirname, resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import {
  indexPaths,
  iterateObligations,
  parseSuite,
  readAcceptanceSuite,
  resolveFlow,
  summarizeCoverage,
} from '@evidence/acceptance';
import {
  stringOption,
  type CommandContext,
  type CommandOptions,
} from '../context.js';
import { getWorkspace } from '../model.js';
import { readWorkspaceFile } from '@evidence/model-io';

/** An artifact-only checkout does not need a source model or a live server. */
export async function inspectPlanCommand(
  options: CommandOptions,
  context: CommandContext,
) {
  const input = stringOption(options.input);
  const workspace = stringOption(options.workspace);
  const plan = input
    ? parseSuite(
        input === '-'
          ? await text(process.stdin)
          : (readWorkspaceFile(
              dirname(resolve(context.cwd, input)),
              resolve(context.cwd, input),
            )?.toString('utf8') ??
              (() => {
                throw new Error(`INSPECT_PLAN_INPUT_NOT_FOUND: ${input}`);
              })()),
      )
    : await readAcceptanceSuite(
        resolve(
          context.cwd,
          workspace ?? getWorkspace(context, options).root,
          indexPaths.acceptanceDir,
        ),
      );
  const ids = Array.isArray(options.flow) ? options.flow : [];
  const selected = ids.length
    ? {
        ...plan,
        data: {
          ...plan.data,
          flows: [...new Set(ids)].map((id) => resolveFlow(plan, id)),
        },
      }
    : plan;
  context.stdout(
    JSON.stringify(
      options.summary
        ? summarizeCoverage(selected)
        : {
            ...selected,
            data: {
              ...selected.data,
              obligations: Array.from(iterateObligations(selected)),
            },
          },
    ),
  );
  return 0;
}
