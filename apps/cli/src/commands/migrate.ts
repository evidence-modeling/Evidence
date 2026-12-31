import { buildRouteAddresses } from '@evidence/fulfillment';
import { migrateModelDirectory } from '@evidence/model-io';
import {
  migrationDeliveryProjector,
  planAndDeliver,
  withWorkspaceLease,
} from '@evidence/runtime';
import type { CommandContext, CommandOptions } from '../context.js';
import { getWorkspace } from '../model.js';

export async function migrateCommand(
  options: CommandOptions,
  context: CommandContext,
) {
  const { dryRun, rollback } = options;
  if (
    (dryRun !== undefined && dryRun !== true) ||
    (rollback !== undefined && rollback !== true)
  )
    throw Error('Use --dry-run or --rollback without a value');
  if (dryRun && rollback)
    throw Error('--dry-run and --rollback are mutually exclusive');
  const { root, model } = getWorkspace(context, options);
  const projection = {
    historicalRoutes: buildRouteAddresses,
    projectDelivery: migrationDeliveryProjector(root),
  };
  const report = dryRun
    ? await migrateModelDirectory(model, { dryRun: true, ...projection })
    : await withWorkspaceLease([root], () =>
        migrateModelDirectory(model, {
          rollback: rollback === true,
          ...projection,
          async regenerate(expectedDigest) {
            // Hold the same lease across the switch and publication.
            await planAndDeliver(root, {}, () => true, expectedDigest);
          },
        }),
      );
  if (options.json) context.stdout(JSON.stringify(report));
  else {
    const group = (title: string, items: string[]) => [
      `${title} (${items.length})`,
      ...items.map((item) => `  ${item}`),
    ];
    context.stdout(
      [
        `Migration: ${report.status}`,
        ...(report.backup ? [`Backup: ${report.backup}`] : []),
        ...group('Files', report.files),
        ...group('Stories', report.stories),
        ...group('Rules', report.rules),
        ...group(
          'Cases',
          report.cases.map(
            ({ ruleId, id, storyId, atStepId }) =>
              `${ruleId}/${id} → ${storyId}#${atStepId}`,
          ),
        ),
        ...group(
          'References',
          report.references.map(
            ({ sourceId, storyId, stepId }) =>
              `${sourceId} → ${storyId}${stepId ? `#${stepId}` : ''}`,
          ),
        ),
        ...(report.deliveryImpact
          ? group(
              'Delivery impact',
              report.deliveryImpact.flatMap(
                ({ dimension, before, after, added, removed, changed }) => [
                  `${dimension}: ${before.count} → ${after.count} (${before.digest === after.digest ? 'unchanged' : 'changed'})`,
                  ...added.map((key) => `  + ${key}`),
                  ...removed.map((key) => `  - ${key}`),
                  ...changed.map((key) => `  ~ ${key}`),
                ],
              ),
            )
          : []),
        ...group(
          'Blockers',
          report.issues.map(({ path, message }) => `${path}: ${message}`),
        ),
      ].join('\n'),
    );
  }
  return report.status === 'blocked' ? 1 : 0;
}
