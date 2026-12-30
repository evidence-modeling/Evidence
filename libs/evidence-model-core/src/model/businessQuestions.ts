import {
  canonicalStepRef,
  compareText,
  digestCanonicalJson,
  isFulfillmentRequest,
  ownerContextOf,
} from '@evidence/schema';
import { indexStoryReview } from '../story/storyReview.js';
import type { DomainGraph } from './graph.js';
import { inspectModelHealth } from './modelHealth.js';
import type { RequestException } from './requestExceptions.js';

type BusinessQuestionCode =
  | 'unhedged_breach_chain'
  | 'dead_end_request'
  | 'missing_breach_rule';

interface BusinessQuestionAnswer {
  readonly id: string;
  readonly label: string;
  readonly recommended?: boolean;
}

const remedies = [
  { id: 'compensate', label: '按约启动补偿' },
  { id: 'negotiate', label: '由双方另行协商处置' },
  { id: 'no-further-remedy', label: '双方约定无额外处置义务' },
] as const;

function answersFor(
  code: BusinessQuestionCode,
  kind: RequestException['kind'],
) {
  if (code === 'missing_breach_rule')
    return [
      { id: 'unfulfilled', label: '未履行约定义务时触发' },
      { id: 'rejected', label: '履行结果未达到约定标准时触发' },
      { id: 'business-review', label: '由约定的业务方核实后触发' },
    ];
  if (code === 'unhedged_breach_chain')
    return [
      { id: 'continue', label: '继续要求履行原补偿' },
      { id: 'escalate', label: '进入约定的争议处理' },
      ...remedies,
    ];
  if (kind === 'deadline')
    return [
      { id: 'continue-after-deadline', label: '到期后仍需继续履约' },
      { id: 'expire', label: '到期自动结束' },
      ...remedies,
    ];
  return [{ id: 'continue', label: '仍需继续履行原约定' }, ...remedies];
}

export interface BusinessQuestionStep {
  readonly storyId: string;
  readonly storyTitle: string;
  readonly entityId: string;
  readonly stepId: string;
  readonly stepRef: string;
  readonly sequence: number;
}

export interface BusinessQuestion {
  readonly id: string;
  readonly code: BusinessQuestionCode;
  readonly title: string;
  readonly question: string;
  readonly answers: readonly BusinessQuestionAnswer[];
  readonly entityId: string;
  readonly entityLabel: string;
  readonly relatedEntityIds: readonly string[];
  readonly contextRef?: string;
  readonly contextLabel?: string;
  readonly steps: readonly BusinessQuestionStep[];
  readonly fingerprint: string;
}

/** Review owns the same decision only while it is pending, not every field on a step. */
function pendingReview(graph: DomainGraph) {
  const { document } = graph;
  const review = indexStoryReview(document, graph);
  const disputed = new Set<string>();
  for (const dispute of document.disputes ?? []) {
    if (dispute.status === 'accepted') continue;
    const targets = dispute.fieldTarget
      ? [
          {
            stepRef: dispute.fieldTarget.targetStepRef,
            proofField: dispute.fieldTarget.fieldName,
          },
        ]
      : dispute.evidenceChain;
    for (const { stepRef, proofField } of targets) {
      const step = review.steps.get(
        canonicalStepRef(stepRef.storyId, stepRef.stepId),
      );
      if (step) disputed.add(`${step.step.workObjectRef}#${proofField}`);
    }
  }
  return (requestId: string, exception: RequestException) => {
    if (
      exception.fields.some(({ entityRef, attribute }) =>
        disputed.has(`${entityRef}#${attribute}`),
      )
    )
      return true;
    return document.assumptions?.some(
      ({ status, category, targetRefs }) =>
        status === 'ai_assumed' &&
        category === 'deadline_and_breach' &&
        targetRefs.some(({ storyId, stepId, entityIds, ruleIds }) => {
          const story = document.stories.find(({ id }) => id === storyId);
          if (!story) return false;
          const steps = stepId
            ? story.steps.filter(({ id }) => id === stepId)
            : story.steps;
          if (!steps.length) return false;
          if (ruleIds?.length)
            return !!exception.ruleId && ruleIds.includes(exception.ruleId);
          if (
            exception.kind === 'amount' ||
            exception.kind === 'quantity' ||
            exception.kind === 'acceptance'
          )
            return false;
          if (exception.kind === 'breach') return false;
          if (entityIds?.length) return entityIds.includes(requestId);
          const requests = new Set(
            steps
              .map(({ workObjectRef }) => workObjectRef)
              .filter((id) => isFulfillmentRequest(graph.getEntity(id))),
          );
          return requests.size === 1 && requests.has(requestId);
        }),
    );
  };
}

/** Recompute from the model, never from whether a local answer was recorded. */
export function deriveBusinessQuestions(
  graph: DomainGraph,
): BusinessQuestion[] {
  const inReview = pendingReview(graph);
  const questions: BusinessQuestion[] = [];
  for (const {
    id,
    code,
    exception,
    targetNodeId,
    title,
    question,
  } of inspectModelHealth(graph).issues) {
    if (
      !exception ||
      (code !== 'dead_end_request' &&
        code !== 'unhedged_breach_chain' &&
        code !== 'missing_breach_rule')
    )
      continue;
    const entity = graph.getEntity(targetNodeId);
    if (!isFulfillmentRequest(entity) || inReview(entity.id, exception))
      continue;
    const relatedEntityIds = [
      ...new Set(
        id === `${code}:${entity.id}`
          ? []
          : exception.fields.map(({ entityRef }) => entityRef),
      ),
    ]
      .filter((ref) => ref !== entity.id && graph.getEntity(ref))
      .sort(compareText);
    const refs = [entity.id, ...relatedEntityIds];
    const contextRef = ownerContextOf(entity);
    const context = contextRef ? graph.getEntity(contextRef) : undefined;
    const steps: BusinessQuestionStep[] = [];
    const facts = [];
    for (const story of graph.document.stories) {
      for (const step of story.steps) {
        if (!refs.includes(step.workObjectRef)) continue;
        const stepRef = canonicalStepRef(story.id, step.id);
        steps.push({
          storyId: story.id,
          storyTitle: story.title,
          entityId: step.workObjectRef,
          stepId: step.id,
          stepRef,
          sequence: step.sequence,
        });
        facts.push({ stepRef, step });
      }
    }
    const edges = new Map(
      refs
        .flatMap((ref) => [...graph.outgoing(ref), ...graph.incoming(ref)])
        .map((edge) => [edge.id, edge]),
    );
    const rules = new Map(
      refs
        .flatMap((ref) => graph.rulesAffecting(ref))
        .map((rule) => [rule.id, rule]),
    );
    const trigger = exception.ruleId && graph.getRule(exception.ruleId);
    if (trigger) rules.set(trigger.id, trigger);
    // Retain the v1 fingerprint for existing Request decisions. A new condition
    // has a distinct ID; unrelated changes elsewhere do not reopen the answer.
    const fingerprint = digestCanonicalJson({
      id,
      entities: refs.map((ref) => graph.getEntity(ref)),
      context,
      edges: [...edges.values()].sort((a, b) => compareText(a.id, b.id)),
      rules: [...rules.values()].sort((a, b) => compareText(a.id, b.id)),
      steps: facts
        .sort((a, b) => compareText(a.stepRef, b.stepRef))
        .map(({ stepRef, step }) => [stepRef, step]),
    });
    questions.push({
      id,
      code,
      title,
      question,
      answers: answersFor(code, exception.kind),
      entityId: entity.id,
      entityLabel: entity.label,
      relatedEntityIds,
      contextRef,
      contextLabel: context?.label,
      steps,
      fingerprint,
    });
  }
  const priority = {
    unhedged_breach_chain: 0,
    dead_end_request: 1,
    missing_breach_rule: 2,
  };
  return questions.sort(
    (a, b) => priority[a.code] - priority[b.code] || compareText(a.id, b.id),
  );
}
