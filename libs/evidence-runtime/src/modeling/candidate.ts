import {
  AcceptanceCompileError,
  projectAcceptanceTests,
} from '@evidence/acceptance-compiler';
import type { StoryIndex } from '@evidence/model-core';
import type { AuthoringPlan } from '@evidence/model-core/change-plan';
import type {
  ModelingBase,
  ModelingDiagnostic,
  ModelingExecuteResponse,
} from '@evidence/protocol/modeling';
import type { DomainModelDocument, RuleCounterexample } from '@evidence/schema';
import { findOccurrence } from './inspectEvidence.js';
import {
  createSnapshotReplay,
  type SnapshotReplay,
  type SnapshotReplayResult,
} from './rehearse.js';
import { measureStage, type ObserveModelingStage } from './workbenchTrace.js';

type Preview = Extract<ModelingExecuteResponse, { status: 'previewed' }>;
type Reports = NonNullable<Preview['rehearsals']>;

function gaps(
  result: SnapshotReplayResult | undefined,
): SnapshotReplayResult['gaps'] {
  if (!result)
    return [
      { code: 'unavailable', message: '没有可执行的流程。', ref: undefined },
    ];
  if (result.passed || result.gaps.length) return result.gaps;
  return [
    {
      code: 'blocked',
      message: '该步骤未通过演练。',
      ref: result.data.blockingRef,
    },
  ];
}

function question(code: string) {
  return (
    code === 'missing_as_of' ||
    code === 'missing' ||
    code === 'missing-observation'
  );
}

/** A complete expanded journey can stand in for a fragment's standalone replay. */
function fragmentCoverage(index: StoryIndex | undefined) {
  const examples = new Map<string, string | undefined>();
  if (!index) return examples;
  for (const flow of index.flows)
    if (flow.fragment) examples.set(flow.flowId, undefined);
  if (!examples.size) return examples;

  const { stories, journeys } = index.graph.document;
  const authored = new Map(stories.map((story) => [story.id, story.steps]));
  const available = new Set(
    journeys.filter((j) => j.status !== 'NEEDS_REBIND').map((j) => j.id),
  );
  for (const { flowId, journey, steps } of index.flows) {
    if (!journey || !available.has(flowId)) continue;
    const reached = new Map<string, Set<string>>();
    const record = (storyId: string, stepId: string) => {
      if (!examples.has(storyId) || examples.get(storyId)) return;
      let seen = reached.get(storyId);
      if (!seen) reached.set(storyId, (seen = new Set()));
      seen.add(stepId);
    };
    for (const { storyId, stepId, callStack } of steps) {
      record(storyId, stepId);
      // The returned evidence replaces the authored slot in the trace.
      for (const { parentStoryId, slotStepId } of callStack ?? [])
        record(parentStoryId, slotStepId);
    }
    for (const [storyId, seen] of reached) {
      // The expanded trace already validates effective prerequisites, which
      // can differ from the standalone lineage. Require every local step.
      if (authored.get(storyId)!.every(({ id }) => seen.has(id)))
        examples.set(storyId, flowId);
    }
  }
  return examples;
}

/** Reuse acceptance's dispatch and exact rule matching to check affected cases. */
export function validateCandidateCounterexamples(
  before: DomainModelDocument,
  candidate: DomainModelDocument,
  plan: AuthoringPlan,
): ModelingDiagnostic[] {
  if (!candidate.rules.some((rule) => rule.counterexamples?.length)) return [];
  const affected = new Set(plan.affectedFlows);
  const prior = new Map(before.rules.map((rule) => [rule.id, rule]));
  const casesByFlow = new Map<
    string,
    { ruleRef: string; example: RuleCounterexample }[]
  >();
  for (const rule of candidate.rules) {
    for (const example of rule.counterexamples ?? []) {
      if (prior.get(rule.id) === rule && !affected.has(example.storyId))
        continue;
      const entries = casesByFlow.get(example.storyId);
      const entry = { ruleRef: rule.id, example };
      if (entries) entries.push(entry);
      else casesByFlow.set(example.storyId, [entry]);
    }
  }
  const failures: ModelingDiagnostic[] = [];
  for (const [storyId, cases] of casesByFlow) {
    const fail = (
      ruleRef: string,
      example: RuleCounterexample,
      reason: string,
    ) => {
      const origin = (
        plan.commands.find(
          ({ command }) =>
            (command.op === 'change_rule' && command.ref === ruleRef) ||
            (command.op === 'rule' &&
              command.rule.counterexamples?.some(
                ({ storyId, id }) =>
                  storyId === example.storyId && id === example.id,
              )) ||
            (command.op === 'story' && command.story.id === example.storyId),
        ) ?? plan.commands[0]
      ).origin;
      if (origin.kind !== 'eml') throw Error('EML 计划缺少源码位置。');
      failures.push({
        code: 'rehearsal.rule_counterexample',
        message: `拒收反例「${example.title}」：${reason}`,
        line: origin.line,
        column: origin.column,
      });
    };
    try {
      const projection = projectAcceptanceTests(candidate, undefined, storyId);
      const replayed = new Set(
        projection.flows.flatMap(({ counterexample }) =>
          counterexample
            ? [`${counterexample.ruleRef}/${counterexample.counterexampleId}`]
            : [],
        ),
      );
      const template = projection.storyReadiness.some(
        (flow) => flow.storyId === storyId && flow.template,
      );
      for (const { ruleRef, example } of cases) {
        if (replayed.has(`${ruleRef}/${example.id}`)) continue;
        fail(
          ruleRef,
          example,
          template
            ? '此故事模板需要绑定输入或返回凭证，不能单独执行。请引用可独立演练的故事步骤。'
            : '未能重放拒收。请先让该故事步骤通过正常演练，再指定应触发拒收的输入。',
        );
      }
    } catch (error) {
      if (!(error instanceof AcceptanceCompileError)) throw error;
      const { ruleRef, example } =
        cases.find(
          ({ ruleRef, example }) => error.ref === `${ruleRef}/${example.id}`,
        ) ?? cases[0];
      fail(ruleRef, example, error.reason);
    }
  }
  return failures;
}

/** Compare failures by occurrence and cause, not display order or text alone. */
export function rehearseCandidate(
  before: DomainModelDocument,
  candidate: DomainModelDocument,
  plan: AuthoringPlan,
  base: ModelingBase,
  operationId: string,
  observe?: ObserveModelingStage,
  requiredReplays?: ReadonlySet<string>,
) {
  const rehearsals: Reports = [];
  const diagnostics: ModelingDiagnostic[] = [];
  const questions: ModelingDiagnostic[] = [];
  const affected = new Set(plan.affectedFlows);
  let passedRequired = 0;
  if (!affected.size)
    return {
      rehearsals,
      diagnostics,
      questions,
      ...(requiredReplays && {
        requiredReplaysPassed: requiredReplays.size === 0,
      }),
    };
  const snapshot = createSnapshotReplay(candidate, base);
  const traces = snapshot.index?.flows ?? [];
  const examples = fragmentCoverage(snapshot.index);
  const lostExamples = new Map<string, string>();
  let baseline: SnapshotReplay | undefined;
  let priorExamples: ReadonlyMap<string, string | undefined> | undefined;
  // A journey-only edit can leave an otherwise unchanged fragment uncovered.
  if (before.journeys.some((j) => j.status !== 'NEEDS_REBIND')) {
    for (const { id } of before.stories) {
      if (!examples.has(id) || examples.get(id)) continue;
      priorExamples ??= fragmentCoverage(
        (baseline ??= createSnapshotReplay(before, base)).index,
      );
      const lost = priorExamples.get(id);
      if (!lost) continue;
      affected.add(id);
      lostExamples.set(id, lost);
    }
  }

  const flows = [
    ...candidate.stories
      .filter((s) => affected.has(s.id))
      .map((s) => ({ kind: 'story' as const, id: s.id, title: s.title })),
    ...candidate.journeys
      .filter((j) => affected.has(j.id))
      .map((j) => ({ kind: 'journey' as const, id: j.id, title: j.title })),
  ];
  for (const { kind, id, title } of flows) {
    if (kind === 'story' && examples.get(id) && !requiredReplays?.has(id))
      continue;
    const result = measureStage(
      observe,
      'rehearse',
      operationId,
      () =>
        snapshot.replay(kind, id) ?? {
          status: 'unavailable' as const,
          passed: false,
        },
    );
    const replay = result.status === 'ok' ? result : undefined;
    const report: Reports[number] = {
      kind,
      title,
      passed: result.passed,
      compiledCount: replay?.compiledCount ?? 0,
      totalCount: replay?.totalCount ?? 0,
      gaps: [],
    };
    rehearsals.push(report);
    if (result.passed) {
      if (requiredReplays?.has(id)) passedRequired++;
      continue;
    }
    // A pre-existing failure is visible, but does not prevent unrelated edits.
    const existed = (kind === 'story' ? before.stories : before.journeys).some(
      (flow) => flow.id === id,
    );
    const lostExample = kind === 'story' ? lostExamples.get(id) : undefined;
    const prior =
      existed && !lostExample
        ? gaps(
            (baseline ??= createSnapshotReplay(before, base)).replay(kind, id),
          )
        : [];
    for (const { code, message, ref, ruleRef, dispatchKey } of gaps(replay)) {
      const fact =
        ref?.kind === 'step' || ref?.kind === 'source'
          ? findOccurrence(traces, ref.id)?.fact
          : undefined;
      const step = fact && 'stepId' in fact ? fact : undefined;
      const introduced = !prior.some(
        (g) =>
          g.ref?.kind === ref?.kind &&
          g.ref?.id === ref?.id &&
          g.code === code &&
          g.ruleRef === ruleRef &&
          g.dispatchKey === dispatchKey &&
          (dispatchKey !== undefined || g.message === message),
      );
      report.gaps.push({
        code,
        message,
        introduced,
        ...(step && { stepId: step.stepId }),
      });
      if (!introduced) continue;
      const authored = plan.commands.find(
        ({ command }) =>
          command.op === 'story' && command.story.id === (fact?.storyId ?? id),
      );
      const journeyId = lostExample ?? id;
      const flow = plan.commands.find(
        ({ command }) =>
          (command.op === 'journey' && command.journey.id === journeyId) ||
          (command.op === 'remove' &&
            command.kind === 'journey' &&
            command.ref === journeyId),
      );
      const origin =
        (step && authored?.stepOrigins?.[step.stepId]) ??
        authored?.origin ??
        flow?.origin ??
        plan.commands[0].origin;
      if (origin.kind !== 'eml') throw Error('EML 计划缺少源码位置。');
      const missing = question(code);
      const detail =
        code === 'missing_as_of' ? '这一步的演练时点是什么？' : message;
      const subject =
        missing && step
          ? (candidate.stories.find((s) => s.id === step.storyId)?.title ??
            title)
          : title;
      (missing ? questions : diagnostics).push({
        code: `rehearsal.${code}`,
        message: `「${subject}」${step ? `步骤 ${step.stepId}` : ''}：${detail}`,
        line: origin.line,
        column: origin.column,
      });
    }
  }
  return {
    rehearsals,
    diagnostics,
    questions,
    ...(requiredReplays && {
      requiredReplaysPassed: passedRequired === requiredReplays.size,
    }),
  };
}
