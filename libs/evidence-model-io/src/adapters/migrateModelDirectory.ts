import { isUtf8 } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import {
  MODEL_MANIFEST_PATH,
  parseModelSourceFiles,
  serializeDomainModel,
  storyExecutionIndex,
  strictValidateDomainModel,
  type ModelSourceFile,
  type ModelSourceParseResult,
} from '@evidence/model-core';
import {
  digestCanonicalJson,
  equalJsonData,
  type DomainModelDocument,
} from '@evidence/schema';
import { verifyContainedPath } from '../workspaceFiles.js';
import { writeFileAtomically } from './atomicIo.js';
import { readRegularFile } from './managedDirectory.js';
import {
  decodeModelRootFiles,
  fileDigestsOf,
  isLegacyStorySourcePath,
  isStorySourcePath,
  modelDigestFromFileDigests,
  readModelFingerprint,
  readModelRootBytes,
} from './modelRoot.js';
import { publishModelTransaction } from './modelTransaction.js';
import { syncDirectory } from './modelTransactionGate.js';
import {
  parseMigrationSources,
  type HistoricalRoutes,
} from './parseMigrationSources.js';

const dimensions = [
  'operations',
  'requestSchemas',
  'responseSchemas',
  'componentSchemas',
  'authorization',
  'positiveSteps',
  'negativeSteps',
  'bruno',
  'ruleResults',
] as const;

/** Stable execution identities and their content digests, never example payloads. */
export type ModelDeliveryProjection = Record<
  (typeof dimensions)[number],
  ReadonlyMap<string, string>
>;

interface DeliveryImpact {
  dimension: keyof ModelDeliveryProjection;
  before: { count: number; digest: string };
  after: { count: number; digest: string };
  added: string[];
  removed: string[];
  changed: string[];
}

function deliveryImpact(
  before: ModelDeliveryProjection,
  after: ModelDeliveryProjection,
): DeliveryImpact[] {
  const summary = (items: ReadonlyMap<string, string>) => ({
    count: items.size,
    digest: digestCanonicalJson(Object.fromEntries(items)),
  });
  return dimensions.map((dimension) => {
    const left = before[dimension];
    const right = after[dimension];
    const added: string[] = [];
    const removed: string[] = [];
    const changed: string[] = [];
    for (const [key, value] of left) {
      if (!right.has(key)) removed.push(key);
      else if (right.get(key) !== value) changed.push(key);
    }
    for (const key of right.keys()) if (!left.has(key)) added.push(key);
    return {
      dimension,
      before: summary(left),
      after: summary(right),
      added: added.sort(),
      removed: removed.sort(),
      changed: changed.sort(),
    };
  });
}

export interface ModelMigrationOptions {
  historicalRoutes?: HistoricalRoutes;
  dryRun?: boolean;
  rollback?: boolean;
  projectDelivery?: (
    document: DomainModelDocument,
  ) => Promise<ModelDeliveryProjection> | ModelDeliveryProjection;
  regenerate?: (expectedDigest: string) => Promise<void>;
}

export interface ModelMigrationReport {
  status: 'blocked' | 'current' | 'preview' | 'migrated' | 'rolled_back';
  issues: { path: string; message: string }[];
  files: string[];
  stories: string[];
  rules: string[];
  cases: { ruleId: string; id: string; storyId: string; atStepId: string }[];
  references: { sourceId: string; storyId: string; stepId?: string }[];
  backup?: string;
  deliveryImpact?: DeliveryImpact[];
}

// The earliest story documents share their path with the new catalog. Bind
// their original bytes to both revisions even when rewritten in place.
function isMigrationPath(file: string) {
  return (
    file === MODEL_MANIFEST_PATH ||
    isLegacyStorySourcePath(file) ||
    isStorySourcePath(file)
  );
}
const backupSchema = z.strictObject({
  version: z.literal(1),
  before: z.string(),
  after: z.string(),
  files: z.array(
    z.strictObject({
      path: z.string().refine(isMigrationPath),
      content: z.string(),
    }),
  ),
});

interface Revision {
  files: ModelSourceFile[];
  fileDigests: Record<string, string>;
  digest: string;
}

function revision(files: ModelSourceFile[]): Revision {
  const fileDigests = fileDigestsOf(files);
  return {
    files,
    fileDigests,
    digest: modelDigestFromFileDigests(fileDigests),
  };
}

function parseRevision(
  files: ModelSourceFile[],
  legacy: boolean,
  historicalRoutes?: HistoricalRoutes,
) {
  const parsed = legacy
    ? parseMigrationSources(files, historicalRoutes)
    : parseModelSourceFiles(files);
  // Don't diagnose missing dependents of files that could not be decoded.
  if (parsed.issues.length) return parsed;
  const { issues, warnings } = strictValidateDomainModel(parsed.document);
  for (const story of parsed.document.stories) {
    if (story.composition?.status === 'NEEDS_REBIND')
      parsed.issues.push({
        path: parsed.sourcePaths.get(story.id) ?? story.id,
        code: 'story.rebind',
        message: `${story.id}: NEEDS_REBIND. Resolve the provider bindings before migration.`,
      });
  }
  for (const issue of [
    ...issues,
    ...(warnings ?? []).filter(({ code }) => code === 'story.dependency'),
  ]) {
    const file = issue.objectId && parsed.sourcePaths.get(issue.objectId);
    parsed.issues.push({
      path: file || issue.path,
      message: file ? `${issue.path}: ${issue.message}` : issue.message,
      code: issue.code,
    });
  }
  return parsed;
}

function describeSources(
  report: ModelMigrationReport,
  { document, sourcePaths }: ModelSourceParseResult,
) {
  for (const [id, file] of sourcePaths) {
    if (isLegacyStorySourcePath(file) || isStorySourcePath(file))
      report.stories.push(id);
  }
  for (const rule of document.rules) {
    report.rules.push(rule.id);
    for (const { id, storyId, atStepId } of rule.counterexamples ?? [])
      report.cases.push({ ruleId: rule.id, id, storyId, atStepId });
  }
  for (const assumption of document.assumptions ?? [])
    for (const { storyId, stepId } of assumption.targetRefs)
      report.references.push({ sourceId: assumption.id, storyId, stepId });
  for (const dispute of document.disputes ?? []) {
    if (dispute.fieldTarget)
      report.references.push({
        sourceId: dispute.id,
        ...dispute.fieldTarget.targetStepRef,
      });
    for (const { stepRef } of dispute.evidenceChain)
      report.references.push({ sourceId: dispute.id, ...stepRef });
  }
}

/** Compare compiled execution and review data, not just serialized Story IDs.
 * Source file order can change; order within a story (including repeated calls)
 * and every step, binding, default and review reference must survive intact. */
function compare(
  before: DomainModelDocument,
  { document: after, issues: errors }: ModelSourceParseResult,
) {
  if (errors.length) return errors;
  const issues: ModelMigrationReport['issues'] = [];
  if (
    !equalJsonData(
      { ...before.manifest, storyFormat: 2 },
      { ...after.manifest, storyFormat: 2 },
    )
  )
    issues.push({
      path: MODEL_MANIFEST_PATH,
      message: 'Migration changed manifest data.',
    });
  for (const key of [
    'entities',
    'relationships',
    'rules',
    'assumptions',
    'disputes',
  ] as const)
    if (!equalJsonData(before[key], after[key]))
      issues.push({ path: key, message: `Migration changed ${key}.` });
  const originalIndex = storyExecutionIndex(before);
  const migratedIndex = storyExecutionIndex(after);
  for (const key of [
    'businessStories',
    'domainStories',
    'issueStories',
    'readStories',
  ] as const) {
    const byId = new Map(
      originalIndex[key].map((story) => [story.id, story] as const),
    );
    for (const story of migratedIndex[key]) {
      const original = byId.get(story.id);
      if (
        !original ||
        !equalJsonData(
          { ...original, sourceOrder: undefined },
          { ...story, sourceOrder: undefined },
        )
      )
        issues.push({
          path: `${key}.${story.id}`,
          message: 'Migration changed story semantics.',
        });
      byId.delete(story.id);
    }
    for (const id of byId.keys())
      issues.push({ path: `${key}.${id}`, message: 'Migration lost a story.' });
  }
  if (issues.length) return issues;
  // Lowering deliberately drops authored details such as explicit provenance.
  const originals = new Map(before.stories.map((story) => [story.id, story]));
  for (const story of after.stories) {
    if (!equalJsonData(originals.get(story.id), story))
      issues.push({
        path: `stories.${story.id}`,
        message: 'Migration changed story source.',
      });
    originals.delete(story.id);
  }
  for (const id of originals.keys())
    issues.push({ path: `stories.${id}`, message: 'Migration lost a story.' });
  return issues;
}

async function publish(
  root: string,
  source: DomainModelDocument,
  from: Revision,
  to: Revision,
  changed: string[],
  rollback: boolean,
  historicalRoutes?: HistoricalRoutes,
) {
  const contents = new Map(
    to.files.map(({ path, content }) => [path, content]),
  );
  const changes = changed.map((file) => ({
    file,
    content: contents.get(file) ?? null,
  }));
  await publishModelTransaction(root, from, to.digest, changes, {
    operationId: `story-migration-${randomUUID()}`,
    // Reread behind the journal gate: any difference aborts before commit.
    verifyMigration(bytes) {
      const issues = compare(
        source,
        parseRevision(decodeModelRootFiles(bytes), rollback, historicalRoutes),
      );
      if (issues.length)
        throw new Error(
          issues.map(({ path, message }) => `${path}: ${message}`).join('\n'),
        );
    },
  });
}

/** Explicit format boundary. As for commitModelDirectory, the publishing caller
 * owns the workspace lease. Preview never creates a backup, journal or lock. */
export async function migrateModelDirectory(
  modelDir: string,
  {
    dryRun = false,
    rollback = false,
    projectDelivery,
    regenerate,
    historicalRoutes,
  }: ModelMigrationOptions = {},
): Promise<ModelMigrationReport> {
  const report: ModelMigrationReport = {
    status: 'blocked',
    issues: [],
    files: [],
    stories: [],
    rules: [],
    cases: [],
    references: [],
  };
  const root = path.resolve(modelDir);
  const backupPath = path.join(root, '.model.backup-stories-v1.json');
  let location = MODEL_MANIFEST_PATH;
  try {
    verifyContainedPath(root, root, 'directory');
    const bytes = await readModelRootBytes(root);
    for (const file of bytes)
      if (!isUtf8(file.bytes))
        report.issues.push({
          path: file.path,
          message: 'Model source is not valid UTF-8.',
        });
    if (report.issues.length) return report;
    const files = decodeModelRootFiles(bytes);
    const manifest = files.find(({ path }) => path === MODEL_MANIFEST_PATH);
    const versioned =
      manifest && JSON.parse(manifest.content)?.storyFormat !== undefined;
    const parsed = parseRevision(files, !versioned, historicalRoutes);
    if (parsed.issues.length) {
      report.issues = parsed.issues;
      return report;
    }
    describeSources(report, parsed);
    if (versioned && !rollback) {
      report.status = 'current';
      return report;
    }
    if (!versioned && rollback)
      throw new Error('Rollback requires a migrated model.');

    const current = revision(files);
    const unchanged = files.filter(({ path }) => !isMigrationPath(path));
    location = backupPath;
    const existing = readRegularFile(backupPath);
    const backup =
      existing && backupSchema.parse(JSON.parse(existing.toString('utf8')));
    if (backup) report.backup = backupPath;
    if (rollback && !backup)
      throw new Error('No story migration backup found.');
    if (backup && current.digest !== (rollback ? backup.after : backup.before))
      throw new Error(
        'The model changed since the migration backup. Refusing to overwrite it.',
      );

    location = MODEL_MANIFEST_PATH;
    const replacements = rollback
      ? backup!.files
      : serializeDomainModel(parsed.document, {
          // Reserve even noncanonical historical filenames for their own ID.
          sourcePaths: new Map(
            [...parsed.sourcePaths].filter(([, file]) =>
              isStorySourcePath(file),
            ),
          ),
        }).filter(({ path }) => isMigrationPath(path));
    const next = revision(
      [...unchanged, ...replacements].sort((a, b) =>
        a.path.localeCompare(b.path),
      ),
    );
    const originals = files.filter(({ path }) => isMigrationPath(path));
    if (
      backup &&
      (next.digest !== (rollback ? backup.before : backup.after) ||
        (!rollback && !equalJsonData(originals, backup.files)))
    ) {
      location = backupPath;
      throw new Error(
        'The migration backup does not match the expected model revision.',
      );
    }
    report.files = [
      ...new Set(
        [...files, ...replacements]
          .map(({ path }) => path)
          .filter(
            (file) => current.fileDigests[file] !== next.fileDigests[file],
          ),
      ),
    ].sort();
    // Parse the isolated candidate with the destination reader, in disk order,
    // before allowing any write (including backup creation).
    const candidate = parseRevision(next.files, rollback, historicalRoutes);
    report.issues = compare(parsed.document, candidate);
    if (report.issues.length) return report;
    // Rollback must remain possible even when the delivery toolchain is broken.
    if (!rollback && projectDelivery) {
      location = 'delivery.before';
      const before = await projectDelivery(parsed.document);
      location = 'delivery.after';
      const after = await projectDelivery(candidate.document);
      report.deliveryImpact = deliveryImpact(before, after);
      for (const {
        dimension,
        added,
        removed,
        changed,
      } of report.deliveryImpact)
        if (added.length || removed.length || changed.length)
          report.issues.push({
            path: `delivery.${dimension}`,
            message: `Migration changed delivery: ${added.length} added, ${removed.length} removed, ${changed.length} changed.`,
          });
      if (report.issues.length) return report;
      location = MODEL_MANIFEST_PATH;
      if ((await readModelFingerprint(root)) !== current.digest)
        throw new Error('Model changed during delivery comparison.');
    }
    if (dryRun) {
      report.status = 'preview';
      return report;
    }
    if (!backup) {
      location = backupPath;
      const data = {
        version: 1,
        before: current.digest,
        after: next.digest,
        files: originals,
      };
      await writeFileAtomically(backupPath, JSON.stringify(data), {
        overwrite: false,
        mode: 0o400,
        async beforeRename() {
          if ((await readModelFingerprint(root)) !== current.digest)
            throw new Error(
              'Model changed during migration. No backup was published.',
            );
        },
      });
      syncDirectory(root);
      report.backup = backupPath;
    }
    location = MODEL_MANIFEST_PATH;
    await publish(
      root,
      parsed.document,
      current,
      next,
      report.files,
      rollback,
      historicalRoutes,
    );
    if (!rollback && regenerate) {
      // Delivery reads through the ordinary strict reader, so the first journal
      // must be idle. A reverse transaction also guards against concurrent edits.
      try {
        await regenerate(next.digest);
      } catch (error) {
        report.issues.push({
          path: 'delivery',
          message: error instanceof Error ? error.message : String(error),
        });
        await publish(
          root,
          parsed.document,
          next,
          current,
          report.files,
          true,
          historicalRoutes,
        );
        return report;
      }
    }
    report.status = rollback ? 'rolled_back' : 'migrated';
  } catch (error) {
    report.issues.push({
      path: location,
      message: error instanceof Error ? error.message : String(error),
    });
  }
  return report;
}
