import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { intakeClue, intakePermission } from '../businessIntake';
import { localDiscussions } from './localDiscussions';

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'evidence-local-discussions-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});
const origin = '/drafts/repair';
const destination = '/projects/one/repair';
const sameName = '/projects/two/repair';
const model = 'repair';
const old = [
  { id: 'gap', fingerprint: 'old', decision: 'answered', text: '历史口述' },
  { id: 'gap', fingerprint: 'active', decision: 'answered', text: '核对回单' },
  { id: 'other', fingerprint: 'active', decision: 'later' },
];

it('keeps independent conditions and old expectations through reopen, revision conflicts and rollback export', () => {
  const host = localDiscussions(directory);
  const migrated = host.process(origin, model, {
    kind: 'read',
    legacy: JSON.stringify(old),
  }).snapshot;
  const item = {
    baseStoryId: 'A',
    storyId: 'C',
    stepRef: 'C#settle',
    entityId: 'receipt',
    field: 'commission',
    valueType: 'int',
    inputIdentity: 'saved-inputs',
    sourceDigest: 'saved-source',
    inputSource: 'C 回单',
    attribution: '独立结算记录第 2 页',
    subject: 'C 续费',
    currency: 'CNY',
    unit: '元',
    period: '2026-01',
    trigger: '实收',
    completion: '结算单',
    revision: 3,
    use: 'holdout',
    expected: 800,
  };
  const first = host.process(origin, model, {
    kind: 'retainComparisonCase',
    base: migrated.revision,
    item,
  }).snapshot;
  const saved = first.comparisonCases![0]!;
  expect(
    host.process(origin, model, {
      kind: 'useComparisonCase',
      id: saved.id,
      revision: 4,
      base: migrated.revision,
    }),
  ).toMatchObject({ stale: true });
  const reopened = localDiscussions(directory);
  expect(
    reopened.process(origin, model, { kind: 'read' }).snapshot.comparisonCases,
  ).toEqual([saved]);
  expect(
    reopened.process(sameName, model, { kind: 'read' }).snapshot
      .comparisonCases,
  ).toBeUndefined();
  const holdout = reopened.process(sameName, model, {
    kind: 'retainComparisonCase',
    base: 0,
    item,
  }).snapshot;
  const promoted = reopened.process(sameName, model, {
    kind: 'retainComparisonCase',
    base: holdout.revision,
    item: { ...item, use: 'regression', revision: 4 },
  }).snapshot;
  expect(promoted.comparisonCases).toEqual([
    { ...holdout.comparisonCases![0], use: 'regression', usedAtRevision: 4 },
  ]);
  const used = reopened.process(origin, model, {
    kind: 'useComparisonCase',
    id: saved.id,
    revision: 4,
    base: first.revision,
  }).snapshot;
  expect(
    reopened.process(origin, model, {
      kind: 'retainComparisonCase',
      base: used.revision,
      item: { ...item, revision: 5 },
    }).snapshot.comparisonCases,
  ).toEqual(used.comparisonCases);
  const alias = reopened.process(origin, model, {
    kind: 'retainComparisonCase',
    base: used.revision,
    item: { ...item, baseStoryId: 'new-main', attribution: 'another document' },
  }).snapshot;
  expect(alias.comparisonCases?.at(-1)).toMatchObject({
    use: 'regression',
    usedAtRevision: 4,
  });
  const next = reopened.process(origin, model, {
    kind: 'retainComparisonCase',
    base: alias.revision,
    item: { ...item, period: '2026-02', expected: 900 },
  }).snapshot;
  expect(next.comparisonCases).toMatchObject([
    { expected: 800, period: '2026-01', use: 'regression', usedAtRevision: 4 },
    { expected: 800, period: '2026-01', use: 'regression', usedAtRevision: 4 },
    { expected: 900, period: '2026-02', use: 'holdout' },
  ]);
  const exported = reopened.process(origin, model, { kind: 'export' });
  expect(exported.archive?.rollbackSnapshot).not.toHaveProperty(
    'comparisonCases',
  );
  expect(exported.archive?.rollbackSnapshot.decisions).toEqual(
    migrated.decisions,
  );
  expect(exported.snapshot).toEqual(next);
});

it('retains changed discovery evidence without reusing the old answer', () => {
  const host = localDiscussions(directory);
  const target = {
    kind: 'call',
    storyId: 'repair',
    stepRef: 'right#sign',
    entityId: 'contract',
    fieldKey: 'amount',
  } as const;
  const retain = (base: number, fingerprint: string) =>
    host.process(origin, model, {
      kind: 'retain',
      base,
      clue: { ...intakeClue('这一笔按什么金额？'), target, fingerprint },
    }).snapshot;
  const first = retain(0, 'discovery:original');
  const answer = host.process(origin, model, {
    kind: 'record',
    base: first.revision,
    entry: {
      id: first.selected!,
      fingerprint: 'discovery:original',
      decision: 'answered',
      text: '从这一笔合同核对',
    },
  }).snapshot;
  expect(retain(answer.revision, 'discovery:original')).toEqual(answer);
  const changed = retain(answer.revision, 'discovery:changed');
  expect(changed.selected).toBe(first.selected);
  expect(changed.clues).toHaveLength(1);
  expect(changed.decisions).toMatchObject([
    { id: first.selected, text: '从这一笔合同核对' },
  ]);
  const rechecked = host.process(origin, model, {
    kind: 'record',
    base: changed.revision,
    entry: {
      id: first.selected!,
      fingerprint: 'discovery:changed',
      decision: 'answered',
      text: '已核对新凭证',
    },
  }).snapshot;
  expect(rechecked.decisions).toMatchObject([
    {
      id: first.selected,
      fingerprint: 'discovery:original',
      text: '从这一笔合同核对',
    },
    {
      id: first.selected,
      fingerprint: 'discovery:changed',
      text: '已核对新凭证',
    },
  ]);
});

it('resumes an interrupted migration without duplicating answers; exports old format and preserves new clues separately', () => {
  const host = localDiscussions(directory);
  const legacy = JSON.stringify(old);
  const first = host.process(origin, model, { kind: 'read', legacy });
  expect(first.migrated).toBe(true);
  expect(first.snapshot.decisions).toEqual(old);
  const backup = path.join(directory, 'discussions', 'backups');
  expect(
    JSON.parse(
      readFileSync(path.join(backup, readdirSync(backup)[0]!), 'utf8'),
    ),
  ).toBe(legacy);
  const reopened = localDiscussions(directory);
  expect(reopened.process(origin, model, { kind: 'read', legacy })).toEqual(
    first,
  );
  const retained = reopened.process(origin, model, {
    kind: 'retain',
    base: first.snapshot.revision,
    clue: intakeClue('月底提成总是对不上'),
  });
  const exported = reopened.process(origin, model, { kind: 'export' });
  expect(JSON.parse(JSON.stringify(exported.archive?.rollback))).toEqual(old);
  expect(exported.snapshot.clues[0]?.id).toBe(retained.snapshot.selected);
  expect(exported.archive?.legacyKey).toBe(
    `evidence.businessDiscussions.v1:${JSON.stringify([origin, model])}`,
  );
  const conflict = reopened.process(origin, model, {
    kind: 'read',
    legacy: JSON.stringify([{ ...old[1], text: '另一份口述' }]),
  });
  expect(conflict.snapshot.migrationConflict).toBe(true);
  expect(conflict.snapshot.decisions.map(({ text }) => text)).toEqual([
    '历史口述',
    '核对回单',
    undefined,
    '另一份口述',
  ]);
});

it('restores legacy history from a rollback export and merges it back without duplicating or losing v2 clues', () => {
  const legacyKey = `evidence.businessDiscussions.v1:${JSON.stringify([origin, model])}`;
  const host = localDiscussions(directory);
  const upgraded = host.process(origin, model, {
    kind: 'read',
    legacy: JSON.stringify(old),
  });
  const retained = host.process(origin, model, {
    kind: 'retain',
    base: upgraded.snapshot.revision,
    clue: intakeClue('月底提成总是对不上'),
  }).snapshot;
  const clue = retained.clues[0];
  if (!clue) throw Error('missing v2-only clue');
  const answered = host.process(origin, model, {
    kind: 'record',
    base: retained.revision,
    entry: {
      id: clue.id,
      fingerprint: clue.fingerprint,
      decision: 'answered',
      text: '要查结算单',
      meaning: 'investigate',
    },
  }).snapshot;
  const exported = host.process(origin, model, { kind: 'export' });
  const { archive, snapshot } = exported;
  if (!archive) throw Error('missing rollback archive');
  expect(archive.legacyKey).toBe(legacyKey);
  const rollbackBytes = JSON.stringify(archive.rollback);
  const recoveredHistory: unknown = JSON.parse(rollbackBytes);
  expect(recoveredHistory).toEqual(old);
  const sidecar = path.join(directory, 'v2-discussions-backup.json');
  writeFileSync(sidecar, JSON.stringify(snapshot), 'utf8');
  const discussionsDir = path.join(directory, 'discussions');
  const storeFile = readdirSync(discussionsDir).find((name) =>
    name.endsWith('.json'),
  );
  if (!storeFile) throw Error('missing live discussion store');
  const liveFile = path.join(discussionsDir, storeFile);
  unlinkSync(liveFile);

  const fresh = localDiscussions(path.join(directory, 'v1-only-profile'));
  expect(
    fresh.process(origin, model, { kind: 'read', legacy: rollbackBytes })
      .snapshot,
  ).toMatchObject({ decisions: old, clues: [] });
  const rolledBackEdit = {
    id: 'new-gap',
    fingerprint: 'active',
    decision: 'later',
  };
  const legacyAfterRollback = JSON.stringify([
    ...archive.rollback,
    rolledBackEdit,
  ]);
  writeFileSync(liveFile, readFileSync(sidecar));
  const reinstalled = localDiscussions(directory);
  expect(reinstalled.process(origin, model, { kind: 'read' }).snapshot).toEqual(
    answered,
  );
  const resumed = reinstalled.process(origin, model, {
    kind: 'read',
    legacy: legacyAfterRollback,
  });
  expect(resumed).toMatchObject({
    migrated: true,
    snapshot: {
      clues: answered.clues,
      selected: clue.id,
      decisions: [...answered.decisions, rolledBackEdit],
    },
  });
  expect(
    reinstalled.process(origin, model, {
      kind: 'read',
      legacy: legacyAfterRollback,
    }),
  ).toEqual(resumed);
});

it('refuses malformed history, preserves it, and does not overwrite an existing destination', () => {
  const host = localDiscussions(directory);
  expect(() =>
    host.process(origin, model, {
      kind: 'read',
      legacy: JSON.stringify([...old, { id: 'unknown' }]),
    }),
  ).toThrow();
  expect(
    host.process(origin, model, { kind: 'read' }).snapshot.decisions,
  ).toEqual([]);
  const retained = host.process(origin, model, {
    kind: 'retain',
    base: 0,
    clue: intakeClue('小王的结算差额'),
  });
  host.process(sameName, model, { kind: 'read', legacy: JSON.stringify(old) });
  expect(() => host.transfer(origin, sameName, model)).toThrow(
    '目标项目已有讨论记录',
  );
  expect(host.process(origin, model, { kind: 'read' }).snapshot).toEqual(
    retained.snapshot,
  );
  host.transfer(origin, destination, model);
  expect(host.process(destination, model, { kind: 'read' }).snapshot).toEqual(
    retained.snapshot,
  );
  expect(
    host.process(sameName, model, { kind: 'read' }).snapshot.decisions,
  ).toEqual(old);
  const dir = path.join(directory, 'discussions');
  const corrupt = path.join(
    dir,
    readdirSync(dir).find(
      (entry) =>
        entry.endsWith('.json') &&
        readFileSync(path.join(dir, entry), 'utf8').includes('小王的结算差额'),
    )!,
  );
  writeFileSync(corrupt, '{');
  expect(() =>
    host.process(destination, model, {
      kind: 'record',
      base: 1,
      entry: { id: 'gap', fingerprint: 'active', decision: 'later' },
    }),
  ).toThrow();
  expect(readFileSync(corrupt, 'utf8')).toBe('{');
});

it('preserves answers to both questions and rejects a write from a stale window', () => {
  const host = localDiscussions(directory);
  const retained = host.process(origin, model, {
    kind: 'retain',
    base: 0,
    clue: intakeClue('月底提成总是对不上'),
  }).snapshot;
  const first = retained.clues[0]!;
  const save = (base: number, fingerprint: string, text: string) =>
    host.process(origin, model, {
      kind: 'record',
      base,
      entry: { id: first.id, fingerprint, decision: 'answered', text },
    });
  const opened = save(
    retained.revision,
    first.fingerprint,
    '小王说应该发 5000 元，财务说 4500 元。',
  ).snapshot;
  const followUp = opened.clues[0]!;
  expect(followUp.id).toBe(first.id);
  expect(followUp.followUp).toBe('小王按什么算的？');
  expect(
    save(retained.revision, first.fingerprint, '冲突窗口中的回答').stale,
  ).toBe(true);
  const resolved = save(
    opened.revision,
    followUp.fingerprint,
    '小王按签约额计算。',
  ).snapshot;
  expect(resolved.decisions.map(({ text }) => text)).toEqual([
    '小王说应该发 5000 元，财务说 4500 元。',
    '小王按签约额计算。',
  ]);
});

it('does not grant write permission to a question after an introduction', () => {
  expect(intakePermission('维修返还后应该如何结算', 'W')).toBe('R');
  expect(intakePermission('只读，不要修改模型，说明维修返还流程', 'W')).toBe(
    'R',
  );
  expect(
    intakePermission(
      '维修完成后退还客户。不要生成发票。请生成第一版故事。',
      'W',
    ),
  ).toBe('W');
  expect(intakePermission('请生成第一版故事。先不要写入模型。', 'W')).toBe('R');
  expect(
    intakePermission('维修单已退还客户。为什么财务还没有结算？', 'W'),
  ).toBe('R');
  expect(intakePermission('月底提成总是对不上', 'W')).toBe('R');
  expect(intakePermission('月底提成总是对不上', 'W', true)).toBe('W');
  expect(
    intakePermission('维修方不退备用机；缺件的不签收。请生成第一版故事。', 'W'),
  ).toBe('W');
  expect(intakePermission('请生成第一版故事。', 'R', true)).toBe('R');
});
