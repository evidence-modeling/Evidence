import type { WorkbenchBusinessQuestion } from '@evidence/desktop-feature-delivery';
import { toast } from '@evidence/desktop-ui-kit';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  DiscussionCommand,
  DiscussionDecision,
  DiscussionIdentity,
  DiscussionSnapshot,
  IntakeClue,
} from '@evidence/desktop-contracts/discussions';

export type DiscussionItem =
  | (WorkbenchBusinessQuestion & {
      kind: 'derived';
      unavailable?: true;
      historical?: true;
    })
  | (IntakeClue & {
      kind: 'clue';
      title: string;
      entityLabel: string;
      answers: [];
      unavailable: boolean;
    });

type Mutation = Exclude<DiscussionCommand, { kind: 'read' | 'export' }>;
const empty: DiscussionSnapshot = {
  version: 2,
  revision: 0,
  clues: [],
  decisions: [],
};

type Decision = 'later' | 'answered';
type QuestionIdentity = Pick<WorkbenchBusinessQuestion, 'id' | 'fingerprint'>;
type StoredDecision = QuestionIdentity & { decision: Decision; text?: string };

type SelectedDiscussion = {
  key: string;
  item: QuestionIdentity;
  baseline?: DiscussionDecision;
  answerDraft?: string;
  answerMeaning?: DiscussionDecision['meaning'];
  opened?: DiscussionItem;
};

const workspaceKey = (rootPath: string, modelId: string) =>
  JSON.stringify([rootPath, modelId]);

function readDecisions(key: string): StoredDecision[] | undefined {
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (!Array.isArray(entries)) return undefined;
    return entries.filter(
      (entry): entry is StoredDecision =>
        entry &&
        typeof entry.id === 'string' &&
        typeof entry.fingerprint === 'string' &&
        (entry.decision === 'later' || entry.decision === 'answered') &&
        (entry.text === undefined || typeof entry.text === 'string'),
    );
  } catch {
    return undefined;
  }
}

function matches(a: QuestionIdentity, b: QuestionIdentity) {
  return a.id === b.id && a.fingerprint === b.fingerprint;
}

function applies(
  entry: StoredDecision,
  item: QuestionIdentity & { legacyFingerprint?: string },
) {
  return (
    matches(entry, item) ||
    (entry.id === item.id && entry.fingerprint === item.legacyFingerprint)
  );
}

function sameDecision(a?: StoredDecision, b?: StoredDecision) {
  return a?.decision === b?.decision && a?.text === b?.text;
}

export function isQuestionInFlow(
  item: WorkbenchBusinessQuestion,
  stepRefs: ReadonlySet<string> | undefined,
  flowId: string,
) {
  return (
    !!stepRefs &&
    item.steps.some(
      ({ storyId, stepRef }) => storyId === flowId && stepRefs.has(stepRef),
    )
  );
}

function useStoredDecisions(key: string) {
  const [stored, setStored] = useState(() => ({
    key,
    decisions: readDecisions(key) ?? [],
  }));
  if (stored.key !== key)
    setStored({ key, decisions: readDecisions(key) ?? [] });
  useEffect(() => {
    const receive = (event: StorageEvent) => {
      if (event.key === key || event.key === null)
        setStored({ key, decisions: readDecisions(key) ?? [] });
    };
    window.addEventListener('storage', receive);
    return () => window.removeEventListener('storage', receive);
  }, [key]);
  const decisions = useMemo(
    () => new Map(stored.decisions.map((item) => [item.id, item])),
    [stored.decisions],
  );
  const displayedDecision = (item: QuestionIdentity) => {
    const entry = decisions.get(item.id);
    return entry && applies(entry, item) ? entry : undefined;
  };
  const save = (
    item: QuestionIdentity,
    decision: Decision,
    text?: string,
    baseline?: StoredDecision,
    notifyConflict = true,
  ) => {
    const entries = readDecisions(key);
    if (!entries) {
      toast.error('无法读取原有记录，未写入新回答。请检查工作台存储。');
      return false;
    }
    const latest = entries.findLast((entry) => entry.id === item.id);
    if (
      latest?.fingerprint !== baseline?.fingerprint ||
      !sameDecision(latest, baseline)
    ) {
      setStored({ key, decisions: entries });
      if (notifyConflict) toast.info('讨论状态已变化，请重新核对。');
      return false;
    }
    const current = entries.filter((entry) => entry.id !== item.id);
    current.push({
      id: item.id,
      fingerprint: item.fingerprint,
      decision,
      text,
    });
    try {
      localStorage.setItem(key, JSON.stringify(current));
    } catch {
      toast.error('无法保存讨论状态，请检查工作台存储后重试。');
      return false;
    }
    setStored({ key, decisions: current });
    return true;
  };
  return { decisions, displayedDecision, save };
}

export function useReviewReminders(rootPath: string, modelId: string) {
  const { decisions, displayedDecision, save } = useStoredDecisions(
    `evidence.reviewReminders.v1:${workspaceKey(rootPath, modelId)}`,
  );
  return {
    postponed: (id: string, liveFingerprint: () => string) => {
      const stored = decisions.get(id);
      return (
        stored?.decision === 'later' && stored.fingerprint === liveFingerprint()
      );
    },
    postpone: (item: QuestionIdentity) =>
      !displayedDecision(item) &&
      save(item, 'later', undefined, decisions.get(item.id)),
  };
}

export function useBusinessDiscussions(
  questions: readonly WorkbenchBusinessQuestion[],
  rootPath: string,
  modelId: string,
  exists: (target: IntakeClue['target']) => boolean = () => true,
  discoveryFingerprint?: (target: IntakeClue['target']) => string | undefined,
) {
  const key = workspaceKey(rootPath, modelId);
  const [loaded, setLoaded] = useState<{
    key: string;
    value: DiscussionSnapshot;
  }>();
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<SelectedDiscussion>();
  const ready = loaded?.key === key;
  const value = ready ? loaded.value : empty;
  const load = useCallback(
    async (current: () => boolean = () => true) => {
      const legacyKey = `evidence.businessDiscussions.v1:${key}`;
      try {
        const legacy = localStorage.getItem(legacyKey);
        const result = await window.evidenceAPI.projects.discussion(rootPath, {
          kind: 'read',
          legacy: legacy ?? undefined,
        });
        if (result.migrated && localStorage.getItem(legacyKey) === legacy)
          localStorage.removeItem(legacyKey);
        if (!current()) return;
        setLoaded((previous) =>
          previous?.key === key &&
          previous.value.revision > result.snapshot.revision
            ? previous
            : { key, value: result.snapshot },
        );
        setError('');
      } catch {
        if (current())
          setError('无法读取或升级本机讨论。原记录未覆盖，请检查存储后重试。');
      }
    },
    [key, rootPath],
  );
  useEffect(() => {
    let live = true;
    const refresh = () => void load(() => live);
    const detach = window.evidenceAPI.projects.onDiscussionChanged(refresh);
    refresh();
    return () => {
      live = false;
      detach();
    };
  }, [load]);
  const apply = async (operation: Mutation) => {
    if (!ready || error) return;
    try {
      const result = await window.evidenceAPI.projects.discussion(
        rootPath,
        operation,
      );
      setLoaded((previous) =>
        previous?.key !== key ||
        previous.value.revision > result.snapshot.revision
          ? previous
          : { key, value: result.snapshot },
      );
      if (!result.stale) return result.snapshot;
      toast.info('另一窗口已更新讨论。请核对后重试，现有记录未覆盖。');
    } catch {
      toast.error('无法保存本机讨论。输入仍在，请检查存储后重试。');
    }
    return undefined;
  };
  const decisions = useMemo(
    () => new Map(value.decisions.map((entry) => [entry.id, entry])),
    [value.decisions],
  );
  const displayedDecision = (
    item: DiscussionIdentity & { legacyFingerprint?: string },
  ) => value.decisions.findLast((entry) => applies(entry, item));
  const items: DiscussionItem[] = [
    ...questions.map((item) => ({ ...item, kind: 'derived' as const })),
    ...value.clues.map((item): DiscussionItem => {
      const modelBound =
        item.target.kind === 'call' ||
        item.fingerprint.startsWith('discovery:');
      const live =
        modelBound && discoveryFingerprint
          ? discoveryFingerprint(item.target)
          : item.fingerprint;
      return {
        ...item,
        fingerprint: live ?? item.fingerprint,
        question: item.followUp ?? item.question,
        kind: 'clue',
        title: '业务线索',
        entityLabel: item.target.kind === 'project' ? '本工作区' : '关联对象',
        answers: [],
        unavailable: !live || !exists(item.target),
      };
    }),
  ];
  const liveIds = new Set(items.map(({ id }) => id));
  for (const entry of decisions.values()) {
    const subject = entry.subject;
    if (!subject || liveIds.has(entry.id)) continue;
    const available =
      exists({
        kind: 'object',
        id: subject.entityId,
        fieldKey: subject.fieldKey,
      }) &&
      (!subject.flowId ||
        exists({
          kind: 'call',
          storyId: subject.flowId,
          stepRef: subject.stepRef,
          fieldKey: subject.fieldKey,
          entityId: subject.entityId,
        }));
    items.push({
      ...entry,
      ...subject,
      kind: 'derived',
      historical: true,
      ...(available ? {} : { unavailable: true }),
      shortQuestion: subject.question,
      answers: [],
      steps: [],
      relatedEntityIds: [],
      entityLabel: '',
    });
  }
  const pending: DiscussionItem[] = [];
  const later: DiscussionItem[] = [];
  const answered: DiscussionItem[] = [];
  const archived: DiscussionItem[] = [];
  for (const item of items) {
    if (item.kind === 'derived' && item.historical) {
      archived.push(item);
      continue;
    }
    const status = displayedDecision(item)?.decision;
    (item.kind === 'clue' && item.unavailable
      ? pending
      : status === 'later'
        ? later
        : status === 'answered'
          ? answered
          : pending
    ).push(item);
  }
  const findCurrent = (item: QuestionIdentity) =>
    items.find((candidate) => matches(candidate, item));
  const active =
    selected?.key === key
      ? (findCurrent(selected.item) ??
        (selected.opened && !liveIds.has(selected.item.id)
          ? { ...selected.opened, unavailable: true as const }
          : undefined))
      : undefined;
  if (selected && !active) setSelected(undefined);
  const latest = active && decisions.get(active.id);
  const baseline = selected?.baseline;
  const activeConflict =
    !!active &&
    !active.unavailable &&
    (!findCurrent(active) ||
      !sameDecision(latest, baseline) ||
      latest?.fingerprint !== baseline?.fingerprint ||
      latest?.meaning !== baseline?.meaning ||
      latest?.at !== baseline?.at);
  const save = async (
    item: QuestionIdentity,
    decision: Decision,
    text?: string,
    meaning?: DiscussionDecision['meaning'],
  ) => {
    const current = findCurrent(item);
    if (
      !current ||
      current.unavailable ||
      (current.kind === 'derived' && current.historical) ||
      activeConflict
    )
      return false;
    const step =
      current.kind === 'derived' && current.source
        ? current.steps[0]
        : undefined;
    const opened = selected;
    const saved = await apply({
      kind: 'record',
      base: value.revision,
      entry: {
        id: item.id,
        fingerprint: item.fingerprint,
        decision,
        text,
        meaning,
        subject:
          current.kind === 'derived'
            ? {
                title: current.title,
                question: current.question,
                entityId: current.entityId,
                flowId: step?.storyId,
                stepRef: step?.stepRef,
                fieldKey: current.source?.field,
              }
            : undefined,
      },
    });
    if (!saved) return false;
    if (opened && matches(opened.item, item)) {
      const baseline = saved.decisions.findLast(({ id }) => id === item.id);
      setSelected((current) =>
        current === opened ? { ...current, baseline } : current,
      );
    }
    return true;
  };
  return {
    ready: ready && !error,
    error,
    retry: load,
    exportArchive: async () => {
      try {
        const { archive, snapshot } =
          await window.evidenceAPI.projects.discussion(rootPath, {
            kind: 'export',
          });
        if (!archive && !snapshot.comparisonCases?.length) return;
        const url = URL.createObjectURL(
          new Blob([JSON.stringify({ ...archive, snapshot }, null, 2)], {
            type: 'application/json',
          }),
        );
        const link = document.createElement('a');
        link.href = url;
        link.download = 'evidence-discussions.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 0);
      } catch {
        toast.error('无法导出本机讨论记录。');
      }
    },
    migrationConflict: value.migrationConflict,
    comparisonCases: value.comparisonCases,
    retainComparisonCase: (
      item: Extract<
        DiscussionCommand,
        { kind: 'retainComparisonCase' }
      >['item'],
    ) => apply({ kind: 'retainComparisonCase', base: value.revision, item }),
    useComparisonCase: (id: string, revision: number) =>
      apply({ kind: 'useComparisonCase', base: value.revision, id, revision }),
    pending,
    later,
    answered,
    archived,
    active,
    selectedClue: value.clues.find(({ id }) => id === value.selected),
    history: decisions,
    decisionsFor: (id: string) =>
      value.decisions.filter((entry) => entry.id === id),
    answerHistory: active
      ? value.decisions.filter(({ id }) => id === active.id)
      : [],
    activeConflict,
    activeDecision: active && displayedDecision(active)?.decision,
    previous:
      active && !displayedDecision(active) ? selected?.baseline : undefined,
    answerDraft: active && selected?.answerDraft,
    answerMeaning: active && selected?.answerMeaning,
    findCurrent,
    retain: async (clue: Omit<IntakeClue, 'id' | 'result'>) => {
      const saved = await apply({ kind: 'retain', base: value.revision, clue });
      return saved?.clues.find(({ id }) => id === saved.selected);
    },
    associate: async (
      id: string,
      result: NonNullable<IntakeClue['result']>,
    ) => {
      const saved = await apply({
        kind: 'associate',
        base: value.revision,
        id,
        result,
      });
      return (
        saved?.clues.some(
          (clue) =>
            clue.id === id && clue.result?.checkpointId === result.checkpointId,
        ) ?? false
      );
    },
    start: (item: QuestionIdentity, answerId?: string) => {
      const current = findCurrent(item);
      if (!current) return false;
      const answer = answerId
        ? current.answers.find(({ id }) => id === answerId)
        : undefined;
      if (answerId && !answer) return false;
      const { id, fingerprint } = current;
      setSelected({
        key,
        item: { id, fingerprint },
        baseline: decisions.get(id),
        answerDraft: answer?.label ?? displayedDecision(current)?.text,
        answerMeaning: displayedDecision(current)?.meaning,
        opened: current,
      });
      if (
        current.kind === 'clue' &&
        current.target.kind === 'project' &&
        current.id !== value.selected
      )
        void apply({ kind: 'select', base: value.revision, id });
      return true;
    },
    postpone: (item: QuestionIdentity) => save(item, 'later'),
    answer: (
      item: QuestionIdentity,
      text: string,
      meaning?: DiscussionDecision['meaning'],
    ) =>
      text.trim()
        ? save(item, 'answered', text, meaning)
        : Promise.resolve(false),
    dismiss: () => setSelected(undefined),
  };
}
