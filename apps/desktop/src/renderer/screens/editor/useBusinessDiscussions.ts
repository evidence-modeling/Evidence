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

function readDecisions(key: string): StoredDecision[] {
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
  return [];
}

function matches(a: QuestionIdentity, b: QuestionIdentity) {
  return a.id === b.id && a.fingerprint === b.fingerprint;
}

function sameDecision(a?: StoredDecision, b?: StoredDecision) {
  return a?.decision === b?.decision && a?.text === b?.text;
}

export function isQuestionInFlow(
  item: WorkbenchBusinessQuestion,
  flowId: string,
  stepRefs?: ReadonlySet<string>,
) {
  return item.gap
    ? item.gap.flowId === flowId
    : !!stepRefs && item.steps.some(({ stepRef }) => stepRefs.has(stepRef));
}

export function recommendBusinessQuestion(
  pending: readonly WorkbenchBusinessQuestion[],
  focus: {
    contextRef?: string;
    entityId?: string;
    stepRef?: string;
    flowId?: string;
    occurrence?: string;
    storySteps?: ReadonlySet<string>;
    storyOnly?: boolean;
  },
) {
  const {
    contextRef,
    entityId,
    stepRef,
    flowId,
    occurrence,
    storySteps,
    storyOnly,
  } = focus;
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
    const inStory = flowId && isQuestionInFlow(item, flowId, storySteps);
    if (storyOnly && !inStory) continue;
    const matchingStep =
      !item.gap &&
      stepRef &&
      item.steps.find((step) => step.stepRef === stepRef);
    const rank =
      item.gap?.flowId === flowId &&
      item.gap?.stepRef === occurrence &&
      item.gap
        ? 6
        : matchingStep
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

function useStoredDecisions(key: string) {
  const [stored, setStored] = useState(() => ({
    key,
    decisions: readDecisions(key),
  }));
  if (stored.key !== key) setStored({ key, decisions: readDecisions(key) });
  useEffect(() => {
    const receive = (event: StorageEvent) => {
      if (event.key === key || event.key === null)
        setStored({ key, decisions: readDecisions(key) });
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
    return entry && matches(entry, item) ? entry : undefined;
  };
  const save = (
    item: QuestionIdentity,
    decision: Decision,
    text?: string,
    baseline?: StoredDecision,
    notifyConflict = true,
  ) => {
    const entries = readDecisions(key);
    const latest = entries.find((entry) => matches(entry, item));
    if (!sameDecision(latest, baseline)) {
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
      !displayedDecision(item) && save(item, 'later'),
  };
}

export function useBusinessDiscussions(
  questions: readonly WorkbenchBusinessQuestion[],
  rootPath: string,
  modelId: string,
) {
  const key = `evidence.businessDiscussions.v1:${workspaceKey(rootPath, modelId)}`;
  const stored = useStoredDecisions(key);
  const { decisions, displayedDecision } = stored;
  const [selected, setSelected] = useState<SelectedDiscussion>();
  const { pending, later, answered } = useMemo(() => {
    const pending: WorkbenchBusinessQuestion[] = [];
    const later: WorkbenchBusinessQuestion[] = [];
    const answered: WorkbenchBusinessQuestion[] = [];
    for (const question of questions) {
      const entry = decisions.get(question.id);
      const status =
        entry && matches(entry, question) ? entry.decision : undefined;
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
    if (!findCurrent(item)) return false;
    const opened = selected?.key === key && matches(selected.item, item);
    const baseline = opened ? selected.baseline : displayedDecision(item);
    return stored.save(item, decision, text, baseline, !opened);
  };
  return {
    pending,
    later,
    answered,
    active,
    activeConflict:
      !!active && !sameDecision(selected?.baseline, displayedDecision(active)),
    activeDecision: active && selected?.baseline?.decision,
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
        baseline,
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
