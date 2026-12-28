import type { AuthoringPlan } from '@evidence/model-core/change-plan';
import type {
  ModelingBase,
  ModelingDiagnostic,
  ModelingExecuteResponse,
} from '@evidence/protocol/modeling';
import type { DomainModelDocument } from '@evidence/schema';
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

/** Compare failures by occurrence and rejecting rule, not display order or text alone. */
export function rehearseCandidate(
  before: DomainModelDocument,
  candidate: DomainModelDocument,
  plan: AuthoringPlan,
  base: ModelingBase,
  operationId: string,
  observe?: ObserveModelingStage,
) {
  const rehearsals: Reports = [];
  const diagnostics: ModelingDiagnostic[] = [];
  const questions: ModelingDiagnostic[] = [];
  const affected = new Set(plan.affectedFlows);
  const flows = [
    ...candidate.stories
      .filter((s) => affected.has(s.id))
      .map((s) => ({ kind: 'story' as const, id: s.id, title: s.title })),
    ...candidate.journeys
      .filter((j) => affected.has(j.id))
      .map((j) => ({ kind: 'journey' as const, id: j.id, title: j.title })),
  ];
  if (!flows.length) return { rehearsals, diagnostics, questions };
  const snapshot = createSnapshotReplay(candidate, base);
  const traces = snapshot.index?.flows ?? [];
  // A fragment has no standalone inputs. Its bound journey is the executable example.
  const roots = new Map(
    candidate.journeys
      .filter((j) => affected.has(j.id) && j.status !== 'NEEDS_REBIND')
      .map((j) => [j.id, j.rootStoryId]),
  );
  const bound = new Set<string>();
  for (const { flowId, journey, steps } of traces) {
    const root = journey && roots.get(flowId);
    if (!root || !steps.length) continue;
    bound.add(root);
    for (const { storyId, callStack } of steps) {
      bound.add(storyId);
      // Slot replacement can remove every step authored by the caller.
      if (callStack)
        for (const { parentStoryId } of callStack) bound.add(parentStoryId);
    }
  }
  let baseline: SnapshotReplay | undefined;
  for (const { kind, id, title } of flows) {
    if (
      kind === 'story' &&
      bound.has(id) &&
      traces.some((f) => f.flowId === id && f.fragment)
    )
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
    if (result.passed) continue;
    // A pre-existing failure is visible, but does not prevent unrelated edits.
    const existed = (kind === 'story' ? before.stories : before.journeys).some(
      (flow) => flow.id === id,
    );
    const prior = existed
      ? gaps((baseline ??= createSnapshotReplay(before, base)).replay(kind, id))
      : [];
    for (const { code, message, ref, ruleRef } of gaps(replay)) {
      const fact =
        ref?.kind === 'step' ? findOccurrence(traces, ref.id)?.fact : undefined;
      const step = fact && 'stepId' in fact ? fact : undefined;
      const introduced = !prior.some(
        (g) =>
          g.ref?.id === ref?.id &&
          g.code === code &&
          g.message === message &&
          g.ruleRef === ruleRef,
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
          command.op === 'story' && command.story.id === (step?.storyId ?? id),
      );
      const flow = plan.commands.find(
        ({ command }) => command.op === 'journey' && command.journey.id === id,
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
  return { rehearsals, diagnostics, questions };
}
