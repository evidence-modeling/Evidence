import type { WorkbenchBusinessQuestion } from '@evidence/desktop-feature-delivery';
import { toast } from '@evidence/desktop-ui-kit';
import { useEffect, useMemo, useState } from 'react';

type Decision = 'later' | 'answered';
type QuestionIdentity = Pick<WorkbenchBusinessQuestion, 'id' | 'fingerprint'>;
type StoredDecision = QuestionIdentity & { decision: Decision; text?: string };

type SelectedDiscussion = {
  key: string;
  item: QuestionIdentity;
  baseline?: StoredDecision;
  answerDraft?: string;
};

const workspaceKey = (rootPath: string, modelId: string) =>
  JSON.stringify([rootPath, modelId]);

function readDecisions(key: string): StoredDecision[] | undefined {
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(entries)) {
      return entries.filter(
        (entry): entry is StoredDecision =>
          entry &&
          typeof entry.id === 'string' &&
          typeof entry.fingerprint === 'string' &&
          (entry.decision === 'later' || entry.decision === 'answered') &&
          (entry.text === undefined || typeof entry.text === 'string'),
      );
    }
  } catch {
    // Discussion history is independent of the model and may be unavailable.
  }
  return undefined;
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

export function recommendBusinessQuestion(
  pending: readonly WorkbenchBusinessQuestion[],
  focus: {
    contextRef?: string;
    entityId?: string;
    stepRef?: string;
    flowId?: string;
    storySteps?: ReadonlySet<string>;
    storyOnly?: boolean;
  },
) {
  const { contextRef, entityId, stepRef, flowId, storySteps, storyOnly } =
    focus;
  if (
    !storyOnly &&
    !contextRef &&
    !entityId &&
    !stepRef &&
    !flowId &&
    !storySteps
  )
    return pending[0];
  let result: WorkbenchBusinessQuestion | undefined;
  let best = 0;
  for (const item of pending) {
    const inStory = flowId && isQuestionInFlow(item, storySteps, flowId);
    if (storyOnly && !inStory) continue;
    const matchingStep =
      stepRef &&
      item.steps.find(
        (step) => step.storyId === flowId && step.stepRef === stepRef,
      );
    const rank = matchingStep
      ? matchingStep.entityId === item.entityId
        ? 5
        : 4
      : entityId &&
          (item.entityId === entityId ||
            item.relatedEntityIds.includes(entityId))
        ? 3
        : inStory
          ? 2
          : contextRef && item.contextRef === contextRef
            ? 1
            : 0;
    if (rank > best) {
      result = item;
      best = rank;
    }
  }
  return result;
}

function useStoredDecisions(key: string, retainHistory = false) {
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
    const current = entries.filter((entry) =>
      retainHistory ? !applies(entry, item) : entry.id !== item.id,
    );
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
) {
  const key = `evidence.businessDiscussions.v1:${workspaceKey(rootPath, modelId)}`;
  const stored = useStoredDecisions(key, true);
  const { decisions, displayedDecision } = stored;
  const [selected, setSelected] = useState<SelectedDiscussion>();
  const { pending, later, answered } = useMemo(() => {
    const pending: WorkbenchBusinessQuestion[] = [];
    const later: WorkbenchBusinessQuestion[] = [];
    const answered: WorkbenchBusinessQuestion[] = [];
    for (const question of questions) {
      const entry = decisions.get(question.id);
      const status =
        entry && applies(entry, question) ? entry.decision : undefined;
      (status === 'later'
        ? later
        : status === 'answered'
          ? answered
          : pending
      ).push(question);
    }
    return { pending, later, answered };
  }, [questions, decisions]);
  const findCurrent = (item: QuestionIdentity) =>
    questions.find((candidate) => matches(candidate, item));
  const active = selected?.key === key ? findCurrent(selected.item) : undefined;
  if (selected && !active) setSelected(undefined);
  const save = (item: QuestionIdentity, decision: Decision, text?: string) => {
    const current = findCurrent(item);
    if (!current) return false;
    const opened = selected?.key === key && matches(selected.item, item);
    const baseline = opened ? selected.baseline : decisions.get(item.id);
    if (!stored.save(current, decision, text, baseline, !opened)) return false;
    if (opened)
      setSelected({
        ...selected,
        baseline: { ...selected.item, decision, text },
        answerDraft: text,
      });
    return true;
  };
  return {
    pending,
    later,
    answered,
    active,
    // Reclassified checks can show the previous text, never use it as model evidence.
    history: decisions,
    activeConflict:
      !!active &&
      (selected?.baseline?.fingerprint !==
        decisions.get(active.id)?.fingerprint ||
        !sameDecision(selected?.baseline, decisions.get(active.id))),
    activeDecision: active && displayedDecision(active)?.decision,
    previous:
      active && !displayedDecision(active) ? selected?.baseline : undefined,
    answerDraft: active && selected?.answerDraft,
    findCurrent,
    start: (item: QuestionIdentity, answerId?: string) => {
      const current = findCurrent(item);
      if (!current) return false;
      const answer = answerId
        ? current.answers.find(({ id }) => id === answerId)
        : undefined;
      if (answerId && !answer) return false;
      const { id, fingerprint } = current;
      const baseline = displayedDecision(current);
      setSelected({
        key,
        item: { id, fingerprint },
        baseline: decisions.get(id),
        answerDraft: answer?.label ?? baseline?.text,
      });
      return true;
    },
    postpone: (item: QuestionIdentity) =>
      displayedDecision(item) === undefined && save(item, 'later'),
    answer: (item: QuestionIdentity, text: string) => {
      const answer = text.trim();
      return !!answer && save(item, 'answered', answer);
    },
    dismiss: () => setSelected(undefined),
  };
}
