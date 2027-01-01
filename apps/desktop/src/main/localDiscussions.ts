import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { renameSync } from 'node:fs';
import { z } from 'zod';
import { createLocalConfig } from '@evidence/desktop-native/config';
import { nextIntakeQuestion } from '../businessIntake';
import type {
  ComparisonCaseInput,
  DiscussionResult,
  DiscussionSnapshot,
} from '@evidence/desktop-contracts/discussions';

const sameComparisonInput = (a: ComparisonCaseInput, b: ComparisonCaseInput) =>
  a.storyId === b.storyId &&
  a.stepRef === b.stepRef &&
  a.inputIdentity === b.inputIdentity &&
  a.period === b.period;

const identity = z.strictObject({
  id: z.string().min(1),
  fingerprint: z.string(),
});
const legacyEntry = identity.extend({
  decision: z.enum(['answered', 'later']),
  text: z.string().optional(),
});
const subject = z.strictObject({
  title: z.string(),
  question: z.string(),
  entityId: z.string(),
  flowId: z.string().optional(),
  stepRef: z.string().optional(),
  fieldKey: z.string().optional(),
});
const decision = legacyEntry.extend({
  at: z.iso.datetime().optional(),
  speaker: z.string().optional(),
  subject: subject.optional(),
  meaning: z
    .enum(['investigate', 'undecided', 'conflict', 'instance', 'proposal'])
    .optional(),
});
const revision = z.number().int().nonnegative();
export const discussionReceiptSchema = z.strictObject({
  storyId: z.string().min(1),
  checkpointId: z.string().min(1),
  revision,
});
const target = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('project') }),
  z.strictObject({
    kind: z.literal('object'),
    id: z.string().min(1),
    fieldKey: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal('call'),
    storyId: z.string().min(1),
    stepRef: z.string().optional(),
    instancePath: z.array(z.string()).optional(),
    fieldKey: z.string().optional(),
    entityId: z.string().optional(),
  }),
]);
const clueInput = z.strictObject({
  fingerprint: z.string(),
  origin: z.enum(['statement', 'material', 'example']),
  quote: z.string().min(1).max(65536),
  question: z.string().min(1),
  impact: z.string().min(1),
  target,
  material: z
    .strictObject({ name: z.string(), location: z.string().optional() })
    .optional(),
});
const clue = clueInput.extend({
  id: z.uuid(),
  result: discussionReceiptSchema.optional(),
  followUp: z.string().optional(),
});
const caseText = z.string().trim().min(1).max(2048);
const comparisonInput = z.strictObject({
  baseStoryId: caseText,
  storyId: caseText,
  stepRef: caseText,
  entityId: caseText,
  field: caseText,
  valueType: caseText,
  inputSource: caseText,
  inputIdentity: z.string().min(1).max(262144),
  attribution: caseText,
  subject: caseText,
  period: caseText,
  currency: caseText,
  unit: caseText,
  trigger: caseText,
  completion: caseText,
  revision,
  sourceDigest: caseText,
  use: z.enum(['holdout', 'regression']),
  expected: z.union([z.string().max(2048), z.number(), z.boolean(), z.null()]),
});
const snapshot = z.strictObject({
  version: z.literal(2),
  revision,
  decisions: z.array(decision),
  clues: z.array(clue),
  comparisonCases: z
    .array(
      comparisonInput.extend({
        id: z.uuid(),
        recordedAt: z.iso.datetime(),
        usedAtRevision: revision.optional(),
      }),
    )
    .optional(),
  selected: z.uuid().optional(),
  migrationConflict: z.literal(true).optional(),
  imported: z.array(z.string()).optional(),
});
const command = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('read'), legacy: z.string().optional() }),
  z.strictObject({ kind: z.literal('export') }),
  z.strictObject({
    kind: z.literal('record'),
    base: revision,
    entry: legacyEntry.extend({
      meaning: decision.shape.meaning,
      subject: decision.shape.subject,
    }),
  }),
  z.strictObject({
    kind: z.literal('retain'),
    base: revision,
    clue: clueInput,
  }),
  z.strictObject({ kind: z.literal('select'), base: revision, id: z.uuid() }),
  z.strictObject({
    kind: z.literal('retainComparisonCase'),
    base: revision,
    item: comparisonInput,
  }),
  z.strictObject({
    kind: z.literal('useComparisonCase'),
    base: revision,
    id: z.uuid(),
    revision,
  }),
  z.strictObject({
    kind: z.literal('associate'),
    base: revision,
    id: z.uuid(),
    result: discussionReceiptSchema,
  }),
]);

function sameDecision(
  a: z.infer<typeof legacyEntry>,
  b: z.infer<typeof legacyEntry>,
) {
  return (
    a.id === b.id &&
    a.fingerprint === b.fingerprint &&
    a.decision === b.decision &&
    a.text === b.text
  );
}

export function localDiscussions(userData: string) {
  const empty: DiscussionSnapshot = {
    version: 2,
    revision: 0,
    decisions: [],
    clues: [],
  };
  const digest = (value: string) =>
    createHash('sha256').update(value).digest('hex');
  const location = (root: string, modelId: string) =>
    digest(JSON.stringify([path.resolve(root), modelId]));
  const stores = new Map<
    string,
    { read(): DiscussionSnapshot; save(value: DiscussionSnapshot): void }
  >();
  function makeStore(key: string) {
    return createLocalConfig(
      path.join(userData, 'discussions', `${key}.json`),
      snapshot,
      empty,
      '无法读取本机讨论记录。原记录未改动。',
    );
  }
  function store(key: string) {
    const existing = stores.get(key);
    if (existing) return existing;
    const created = makeStore(key);
    stores.set(key, created);
    return created;
  }
  function save(key: string, value: DiscussionSnapshot) {
    const next = { ...value, revision: value.revision + 1 };
    store(key).save(next);
    return next;
  }
  return {
    process(root: string, modelId: string, input: unknown): DiscussionResult {
      const operation = command.parse(input);
      const key = location(root, modelId);
      const current = store(key).read();
      if (operation.kind === 'export') {
        const clueIds = new Set(current.clues.map(({ id }) => id));
        const rollback = current.decisions
          .filter(({ id }) => !clueIds.has(id))
          .map(({ id, fingerprint, decision, text }) => ({
            id,
            fingerprint,
            decision,
            text,
          }));
        const { comparisonCases: _cases, ...rollbackSnapshot } = current;
        return {
          snapshot: current,
          archive: {
            rollbackSnapshot,
            legacyKey:
              'evidence.businessDiscussions.v1:' +
              JSON.stringify([root, modelId]),
            rollback,
          },
        };
      }
      if (operation.kind === 'read') {
        if (operation.legacy === undefined) return { snapshot: current };
        const migrationId = digest(operation.legacy);
        if (current.imported?.includes(migrationId))
          return { snapshot: current, migrated: true };
        const old = z.array(legacyEntry).parse(JSON.parse(operation.legacy));
        const decisions = [...current.decisions];
        let conflict = current.migrationConflict;
        for (const entry of old) {
          if (decisions.some((saved) => sameDecision(saved, entry))) continue;
          if (
            current.decisions.some(
              (saved) =>
                saved.id === entry.id &&
                saved.fingerprint === entry.fingerprint,
            )
          )
            conflict = true;
          decisions.push(entry);
        }
        // Keep the verified pre-upgrade bytes apart from the live store, keyed by content.
        const backup = createLocalConfig(
          path.join(
            userData,
            'discussions',
            'backups',
            `${key}-${digest(operation.legacy)}.json`,
          ),
          z.string(),
          '',
        );
        if (backup.read() !== operation.legacy) backup.save(operation.legacy);
        if (backup.read() !== operation.legacy)
          throw Error('无法核对旧记录备份。');
        const expected = save(key, {
          ...current,
          decisions,
          migrationConflict: conflict,
          imported: [...(current.imported ?? []), migrationId],
        });
        const persisted = store(key).read();
        if (
          JSON.stringify(persisted) !== JSON.stringify(snapshot.parse(expected))
        )
          throw Error('无法核对升级后的讨论记录。');
        return { snapshot: persisted, migrated: true };
      }
      if (operation.base !== current.revision)
        return { snapshot: current, stale: true };
      switch (operation.kind) {
        case 'record': {
          const previous = current.decisions.findLast(
            ({ id }) => id === operation.entry.id,
          );
          if (
            previous &&
            sameDecision(previous, operation.entry) &&
            previous.meaning === operation.entry.meaning
          )
            return { snapshot: current };
          const { entry } = operation;
          const item = current.clues.find(({ id }) => id === entry.id);
          if (item) {
            // A story association binds future answers to live evidence. Older
            // questionnaire answers have no such basis and remain history.
            const modelBound =
              item.target.kind === 'call' ||
              item.fingerprint.startsWith('discovery:');
            if (
              modelBound
                ? !entry.fingerprint.startsWith('discovery:')
                : item.fingerprint !== entry.fingerprint
            )
              throw Error('回答依据与当前线索不一致。');
          }
          const followUp =
            item &&
            entry.decision === 'answered' &&
            !entry.meaning &&
            !item.followUp &&
            item.target.kind === 'project' &&
            !item.fingerprint.startsWith('discovery:') &&
            entry.text
              ? nextIntakeQuestion(item, entry.text)
              : undefined;
          return {
            snapshot: save(key, {
              ...current,
              decisions: [
                ...current.decisions,
                { ...entry, at: new Date().toISOString(), speaker: '本机用户' },
              ],
              clues: followUp
                ? current.clues.map((clue) =>
                    clue === item
                      ? { ...clue, followUp, fingerprint: 'intake:2' }
                      : clue,
                  )
                : current.clues,
            }),
          };
        }
        case 'retain': {
          const { clue } = operation;
          const match = current.clues.find(
            (item) =>
              item.origin === clue.origin &&
              item.quote === clue.quote &&
              item.fingerprint.startsWith('discovery:') ===
                clue.fingerprint.startsWith('discovery:') &&
              JSON.stringify(item.material) === JSON.stringify(clue.material) &&
              JSON.stringify(item.target) === JSON.stringify(clue.target),
          );
          if (match && match.id === current.selected)
            return { snapshot: current };
          const selected = match?.id ?? randomUUID();
          return {
            snapshot: save(key, {
              ...current,
              selected,
              clues: match
                ? current.clues
                : [...current.clues, { ...clue, id: selected }],
            }),
          };
        }
        case 'select': {
          if (
            !current.clues.some(({ id }) => id === operation.id) ||
            current.selected === operation.id
          )
            return { snapshot: current };
          return {
            snapshot: save(key, { ...current, selected: operation.id }),
          };
        }
        case 'retainComparisonCase': {
          const cases = current.comparisonCases ?? [];
          const mentioned = operation.item;
          const priorUse = cases.find(
            (entry) =>
              entry.use === 'regression' &&
              sameComparisonInput(entry, mentioned),
          );
          const item =
            priorUse && mentioned.use === 'holdout'
              ? { ...mentioned, use: priorUse.use }
              : mentioned;
          const {
            revision: _revision,
            sourceDigest: _digest,
            ...criterion
          } = item;
          const promote =
            item.use === 'regression' &&
            cases.some(
              (entry) =>
                entry.use === 'holdout' && sameComparisonInput(entry, item),
            );
          const retained = promote
            ? cases.map((entry) =>
                entry.use === 'holdout' && sameComparisonInput(entry, item)
                  ? {
                      ...entry,
                      use: 'regression' as const,
                      usedAtRevision: item.revision,
                    }
                  : entry,
              )
            : cases;
          if (
            retained.some(
              ({
                id: _id,
                recordedAt: _at,
                usedAtRevision: _used,
                revision: _priorRevision,
                sourceDigest: _priorDigest,
                ...prior
              }) => JSON.stringify(prior) === JSON.stringify(criterion),
            )
          )
            return {
              snapshot: promote
                ? save(key, { ...current, comparisonCases: retained })
                : current,
            };
          return {
            snapshot: save(key, {
              ...current,
              comparisonCases: [
                ...retained,
                {
                  ...item,
                  id: randomUUID(),
                  recordedAt: new Date().toISOString(),
                  ...(priorUse?.usedAtRevision !== undefined && {
                    usedAtRevision: priorUse.usedAtRevision,
                  }),
                },
              ],
            }),
          };
        }
        case 'useComparisonCase': {
          const item = current.comparisonCases?.find(
            ({ id }) => id === operation.id,
          );
          if (item?.use !== 'holdout') return { snapshot: current };
          return {
            snapshot: save(key, {
              ...current,
              comparisonCases: current.comparisonCases!.map((entry) =>
                entry.use === 'holdout' && sameComparisonInput(entry, item)
                  ? {
                      ...entry,
                      use: 'regression',
                      usedAtRevision: operation.revision,
                    }
                  : entry,
              ),
            }),
          };
        }
        case 'associate': {
          const item = current.clues.find(({ id }) => id === operation.id);
          if (!item || item.result) return { snapshot: current };
          return {
            snapshot: save(key, {
              ...current,
              clues: current.clues.map((clue) =>
                clue === item
                  ? {
                      ...clue,
                      target: {
                        kind: 'call',
                        storyId: operation.result.storyId,
                      },
                      result: operation.result,
                    }
                  : clue,
              ),
            }),
          };
        }
      }
    },
    transfer(from: string, to: string, modelId: string) {
      const before = location(from, modelId);
      const after = location(to, modelId);
      const current = store(before).read();
      if (!current.revision || before === after) return;
      const existing = store(after).read();
      if (
        existing.revision !== 0 &&
        JSON.stringify(existing) !== JSON.stringify(current)
      )
        throw Error('目标项目已有讨论记录。草稿仍保留，请另选保存位置。');
      if (!existing.revision)
        renameSync(
          path.join(userData, 'discussions', `${before}.json`),
          path.join(userData, 'discussions', `${after}.json`),
        );
      if (JSON.stringify(store(after).read()) !== JSON.stringify(current))
        throw Error('无法核对移交后的讨论记录。');
    },
  };
}
