import {
  deriveBusinessQuestions,
  type BusinessQuestion,
  type DomainGraph,
} from '@evidence/model-core';
import { toast } from '@evidence/desktop-ui-kit';
import { useEffect, useMemo, useState } from 'react';

type Decision = 'later' | 'answered';
type QuestionIdentity = Pick<BusinessQuestion, 'id' | 'fingerprint'>;
type StoredDecision = QuestionIdentity & { decision: Decision };

type SelectedDiscussion = {
  key: string;
  item: QuestionIdentity;
  answerDraft?: { text: string };
};

const storageKey = (rootPath: string, modelId: string) =>
  `evidence.businessDiscussions.v1:${JSON.stringify([rootPath, modelId])}`;

function readDecisions(key: string): StoredDecision[] {
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(entries)) {
      return entries.filter(
        (entry): entry is StoredDecision =>
          entry &&
          typeof entry.id === 'string' &&
          typeof entry.fingerprint === 'string' &&
          (entry.decision === 'later' || entry.decision === 'answered'),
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

export function recommendBusinessQuestion(
  pending: readonly BusinessQuestion[],
  focus: {
    contextRef?: string;
    entityId?: string;
    stepRef?: string;
    storySteps?: ReadonlySet<string>;
  },
) {
  const { contextRef, entityId, stepRef, storySteps } = focus;
  if (!contextRef && !entityId && !stepRef && !storySteps) return pending[0];
  let result: BusinessQuestion | undefined;
  let best = 0;
  for (const item of pending) {
    const matchingStep =
      stepRef && item.steps.find((step) => step.stepRef === stepRef);
    const rank = matchingStep
      ? matchingStep.entityId === item.entityId
        ? 5
        : 4
      : entityId &&
          (item.entityId === entityId ||
            item.relatedEntityIds.includes(entityId))
        ? 3
        : storySteps && item.steps.some((step) => storySteps.has(step.stepRef))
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

export function useBusinessDiscussions(graph: DomainGraph, rootPath: string) {
  const key = storageKey(rootPath, graph.document.manifest.id);
  const [stored, setStored] = useState(() => ({
    key,
    decisions: readDecisions(key),
  }));
  const [selected, setSelected] = useState<SelectedDiscussion>();
  if (stored.key !== key) setStored({ key, decisions: readDecisions(key) });
  useEffect(() => {
    const receive = (event: StorageEvent) => {
      if (event.key === key || event.key === null)
        setStored({ key, decisions: readDecisions(key) });
    };
    window.addEventListener('storage', receive);
    return () => window.removeEventListener('storage', receive);
  }, [key]);
  const questions = useMemo(() => deriveBusinessQuestions(graph), [graph]);
  const { pending, later } = useMemo(() => {
    const decisions = new Map(stored.decisions.map((item) => [item.id, item]));
    const pending: BusinessQuestion[] = [];
    const later: BusinessQuestion[] = [];
    for (const question of questions) {
      const entry = decisions.get(question.id);
      const decision =
        entry && matches(entry, question) ? entry.decision : undefined;
      if (decision === 'later') later.push(question);
      else if (decision !== 'answered') pending.push(question);
    }
    return { pending, later };
  }, [questions, stored.decisions]);
  const active =
    selected?.key === key
      ? pending.find((item) => matches(selected.item, item))
      : undefined;
  if (selected && !active) setSelected(undefined);

  const answerDraft = active ? selected?.answerDraft : undefined;
  const currentDecision = (item: QuestionIdentity) =>
    readDecisions(key).find((entry) => matches(entry, item))?.decision;
  const isReplyCurrent = (item: QuestionIdentity) =>
    !!active && matches(active, item) && currentDecision(item) === undefined;

  const save = (item: BusinessQuestion, decision?: Decision) => {
    const current = readDecisions(key).filter((entry) => entry.id !== item.id);
    if (decision)
      current.push({ id: item.id, fingerprint: item.fingerprint, decision });
    try {
      if (current.length) localStorage.setItem(key, JSON.stringify(current));
      else localStorage.removeItem(key);
    } catch {
      toast.error('无法保存讨论状态，请检查工作台存储后重试。');
      return false;
    }
    setStored({ key, decisions: current });
    return true;
  };
  return {
    pending,
    later,
    active,
    answerDraft,
    isReplyCurrent,
    start: (item: BusinessQuestion, answerId?: string) => {
      const current = questions.find((candidate) => matches(candidate, item));
      if (!current) return false;
      const answer = answerId
        ? current.answers.find(({ id }) => id === answerId)
        : undefined;
      if (answerId && !answer) return false;
      const decision = currentDecision(current);
      if (decision === 'answered' || (decision === 'later' && !save(current)))
        return false;
      const { id, fingerprint } = current;
      setSelected({
        key,
        item: { id, fingerprint },
        answerDraft: answer && { text: answer.label },
      });
      return true;
    },
    postpone: (item: BusinessQuestion) => {
      if (
        pending.some((candidate) => matches(candidate, item)) &&
        currentDecision(item) === undefined &&
        save(item, 'later') &&
        active &&
        matches(active, item)
      )
        setSelected(undefined);
    },
    answer: (item: BusinessQuestion) => {
      if (isReplyCurrent(item) && save(item, 'answered'))
        setSelected(undefined);
    },
    dismiss: () => setSelected(undefined),
  };
}
