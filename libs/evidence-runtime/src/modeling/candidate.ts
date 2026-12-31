import { selectStoryPlans, storyPlanTarget } from '@evidence/model-core';
import {
  AcceptanceCompileError,
  projectAcceptanceTests,
} from '@evidence/acceptance-compiler';
import type { AuthoringPlan } from '@evidence/model-core/change-plan';
import type {
  ModelingBase,
  ModelingDiagnostic,
  ModelingExecuteResponse,
} from '@evidence/protocol/modeling';
import {
  canonicalStepRef,
  type DomainModelDocument,
  type RuleCounterexample,
} from '@evidence/schema';
import {
  coveringAuthoredCompositions,
  fragmentCoverage,
} from './fragmentCoverage.js';
import { findOccurrence } from './inspectEvidence.js';
import { describeMissingStoryInput } from './storyInputs.js';
import {
  createSnapshotReplay,
  replayFlowsFor,
  type EntitlementPolicy,
  type SnapshotReplay,
  type SnapshotReplayResult,
} from './rehearse.js';
import { measureStage, type ObserveModelingStage } from './workbenchTrace.js';

type Preview = Extract<ModelingExecuteResponse, { status: 'previewed' }>;
type Reports = NonNullable<Preview['rehearsals']>;

type RequiredReplays = {
  flowIds: ReadonlySet<string>;
  /** Only the baseline of an explicitly authorized inversion can use coverage. */
  inversionBaselineId?: string;
};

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

type Gap = SnapshotReplayResult['gaps'][number];

function sameGap(a: Gap, b: Gap): boolean {
  return (
    a.ref?.kind === b.ref?.kind &&
    a.ref?.id === b.ref?.id &&
    a.code === b.code &&
    a.ruleRef === b.ruleRef &&
    a.dispatchKey === b.dispatchKey &&
    (a.dispatchKey !== undefined || a.message === b.message)
  );
}

function authoredOrigin(plan: AuthoringPlan, storyId: string, stepId?: string) {
  for (const { command, origin, stepOrigins } of plan.commands) {
    if (
      command.op === 'author_sources' &&
      command.sources.some((source) => source.id === storyId)
    )
      return (
        (stepId && stepOrigins?.[canonicalStepRef(storyId, stepId)]) ||
        stepOrigins?.[storyId] ||
        origin
      );
  }
  return undefined;
}

/** Reuse acceptance's dispatch and exact rule matching to check affected cases. */
export function validateCandidateCounterexamples(
  before: DomainModelDocument,
  candidate: DomainModelDocument,
  plan: AuthoringPlan,
): ModelingDiagnostic[] {
  if (!candidate.rules.some((rule) => rule.counterexamples?.length)) return [];
  const affected = new Set(plan.affectedFlows);
  for (const { storyId } of selectStoryPlans(candidate, { affected }))
    affected.add(storyId);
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
      const origin =
        plan.commands.find(
          ({ command }) =>
            (command.op === 'change_rule' && command.ref === ruleRef) ||
            (command.op === 'rule' &&
              command.rule.counterexamples?.some(
                ({ storyId, id }) =>
                  storyId === example.storyId && id === example.id,
              )),
        )?.origin ??
        authoredOrigin(plan, example.storyId, example.atStepId) ??
        plan.commands[0].origin;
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
  requiredReplays?: RequiredReplays,
  authorizeEntitlement?: EntitlementPolicy,
) {
  const rehearsals: Reports = [];
  const diagnostics: ModelingDiagnostic[] = [];
  const questions: ModelingDiagnostic[] = [];
  const affected = new Set(plan.affectedFlows);
  const requiredIds = requiredReplays?.flowIds;
  let passedRequired = 0;
  if (!affected.size)
    return {
      rehearsals,
      diagnostics,
      questions,
      ...(requiredIds && {
        requiredReplaysPassed: requiredIds.size === 0,
      }),
    };
  const snapshot = createSnapshotReplay(candidate, base, authorizeEntitlement);
  const traces = snapshot.index?.flows ?? [];
  const examples = fragmentCoverage(snapshot.index);
  const lostExamples = new Map<string, string>();
  let baseline: SnapshotReplay | undefined;
  const priorSnapshot = () =>
    (baseline ??= createSnapshotReplay(before, base, authorizeEntitlement));
  let fragmentBaselineId: string | undefined;
  let retainedCoverage: Set<string> | undefined;
  let baselineWitnesses: Set<string> | undefined;
  let replayedCompositions: Set<string> | undefined;
  const authorizedBaseline = requiredReplays?.inversionBaselineId;
  if (authorizedBaseline) {
    const original = priorSnapshot();
    if (
      original.index?.flows.some(
        ({ flowId, fragment }) => flowId === authorizedBaseline && fragment,
      )
    ) {
      fragmentBaselineId = authorizedBaseline;
      const candidateCoverage = new Set(
        coveringAuthoredCompositions(snapshot.index, fragmentBaselineId),
      );
      retainedCoverage = new Set();
      for (const id of coveringAuthoredCompositions(
        original.index,
        fragmentBaselineId,
      )) {
        // Report regressions on every original example, not just the first witness.
        affected.add(id);
        if (candidateCoverage.has(id)) retainedCoverage.add(id);
      }
    }
  }
  let priorExamples: ReadonlyMap<string, string | undefined> | undefined;
  // A composition-only edit can leave an otherwise unchanged fragment uncovered.
  if (
    before.stories.some(
      ({ composition }) => composition && composition.status !== 'NEEDS_REBIND',
    )
  ) {
    for (const [id, witness] of examples) {
      if (witness) continue;
      priorExamples ??= fragmentCoverage(priorSnapshot().index);
      const lost = priorExamples.get(id);
      if (!lost) continue;
      affected.add(id);
      lostExamples.set(id, lost);
    }
  }

  const flows = replayFlowsFor(snapshot.sources, affected, requiredIds);
  for (const { id, ...summary } of flows) {
    const { title, composition } = summary;
    if (
      !composition &&
      ((id === fragmentBaselineId && retainedCoverage?.size) ||
        (!requiredIds?.has(id) && examples.get(id)))
    )
      continue;
    const result = measureStage(
      observe,
      'rehearse',
      operationId,
      () =>
        snapshot.replay(id) ?? {
          status: 'unavailable' as const,
          passed: false,
        },
    );
    const replay = result.status === 'ok' ? result : undefined;
    const report: Reports[number] = {
      ...summary,
      passed: result.passed,
      verificationStatus: replay?.verificationStatus ?? 'incomplete',
      compiledCount: replay?.compiledCount ?? 0,
      totalCount: replay?.totalCount ?? 0,
      gaps: [],
    };
    rehearsals.push(report);
    const lostExample = composition ? undefined : lostExamples.get(id);
    const comparePrior =
      (!result.passed || authorizedBaseline !== undefined) &&
      !lostExample &&
      priorSnapshot().sources.root(id);
    const priorReplay =
      comparePrior && !!comparePrior.source.composition === !!composition
        ? priorSnapshot().replay(id)
        : undefined;
    if (
      authorizedBaseline &&
      priorReplay?.gaps.some(
        (gap) =>
          gap.dispatchRejection && !replay?.gaps.some((g) => sameGap(gap, g)),
      )
    ) {
      const { origin } =
        plan.commands.find(
          ({ command }) => command.op === 'invert_dependency',
        ) ?? plan.commands[0];
      if (origin.kind !== 'eml') throw Error('EML 计划缺少源码位置。');
      diagnostics.push({
        code: 'rehearsal.rejection_changed',
        message: `「${title}」不再触发原演练中的拒收。`,
        line: origin.line,
        column: origin.column,
      });
    }
    if (result.passed) {
      if (requiredIds?.has(id) && id !== fragmentBaselineId) passedRequired++;
      if (authorizedBaseline && composition) {
        (replayedCompositions ??= new Set()).add(id);
        // Fresh coverage cannot stand in for the selected baseline. One
        // original composition must actually pass on both snapshots.
        if (retainedCoverage?.has(id) && priorReplay?.passed) {
          if (!baselineWitnesses) {
            baselineWitnesses = new Set();
            passedRequired++;
          }
          baselineWitnesses.add(id);
        }
      }
      continue;
    }
    // A pre-existing failure is visible, but does not prevent unrelated edits.
    const prior = comparePrior ? gaps(priorReplay) : [];
    for (const gap of gaps(replay)) {
      const { code, message, ref } = gap;
      const occurrence =
        ref?.kind === 'step' && snapshot.sources.occurrence(ref.id);
      const fact =
        !occurrence && (ref?.kind === 'step' || ref?.kind === 'source')
          ? findOccurrence(traces, ref.id)?.fact
          : undefined;
      const root = snapshot.sources.root(id);
      const target = occurrence ? occurrence.item.ref : fact?.ref;
      const row = root && target ? storyPlanTarget(root, target) : undefined;
      const introduced = !prior.some((g) => sameGap(gap, g));
      const missingKind =
        code === 'missing_as_of'
          ? 'clock'
          : code === 'missing'
            ? 'input'
            : code === 'missing-observation'
              ? 'observation'
              : undefined;
      const story =
        missingKind && row ? snapshot.sources.authored(row.storyId) : undefined;
      const missing =
        missingKind &&
        describeMissingStoryInput(
          before,
          missingKind,
          story &&
            row && {
              storyId: story.id,
              stepId: row.stepId,
              title: story.title,
              activity: row.step.activity,
              simulation:
                story.provenance === 'simulation' ||
                ('provenance' in row.step &&
                  row.step.provenance === 'simulation'),
            },
          gap.input,
        );
      report.gaps.push({
        code,
        message: !missing
          ? message
          : missing.sample
            ? '缺少演练样本。'
            : missing.message,
        introduced,
        ...(row && { stepId: row.stepId, instanceId: row.instanceId }),
      });
      if (!introduced) continue;
      // Preserve incomplete source drafts as drafts. Never turn a previously executable story into one silently.
      if (
        !composition &&
        !priorReplay?.passed &&
        !requiredIds?.has(id) &&
        plan.commands.some(
          ({ command }) =>
            command.op === 'author_sources' &&
            command.sources.some(
              (source) => source.id === id && source.provenance !== 'record',
            ),
        ) &&
        (code === 'no_steps' ||
          code === 'input_missing' ||
          code === 'domain_input_missing' ||
          code === 'query_target_unbound')
      )
        continue;
      const changedId = lostExample ?? id;
      const flow = plan.commands.find(
        ({ command }) =>
          (command.op === 'author_sources' &&
            command.sources.some((s) => s.id === changedId)) ||
          (command.op === 'remove' &&
            command.kind === 'story' &&
            command.ref === changedId),
      );
      const origin =
        (row && root?.composite
          ? authoredOrigin(plan, id, row.path[0])
          : undefined) ??
        authoredOrigin(
          plan,
          row?.storyId ?? fact?.storyId ?? id,
          row?.stepId,
        ) ??
        flow?.origin ??
        plan.commands[0].origin;
      if (origin.kind !== 'eml') throw Error('EML 计划缺少源码位置。');
      (missing && !missing.sample ? questions : diagnostics).push({
        code: `rehearsal.${code}`,
        message: missing
          ? missing.message
          : `「${title}」${row ? `步骤 ${root?.composite ? row.alias : row.stepId}` : ''}：${message}`,
        line: origin.line,
        column: origin.column,
      });
    }
  }
  let coveredStories: string[] | undefined;
  let coveringCompositions = baselineWitnesses;
  if (fragmentBaselineId && baselineWitnesses)
    coveredStories = [fragmentBaselineId];
  if (replayedCompositions) {
    const verified = fragmentCoverage(snapshot.index, replayedCompositions);
    for (const [id, witness] of verified) {
      if (
        !witness ||
        !flows.some((flow) => flow.id === id) ||
        requiredIds?.has(id)
      )
        continue;
      (coveredStories ??= []).push(id);
      (coveringCompositions ??= new Set()).add(witness);
    }
  }
  return {
    rehearsals,
    diagnostics,
    questions,
    ...(coveredStories &&
      coveringCompositions && {
        verifiedCoverage: {
          storyIds: coveredStories,
          compositionIds: coveringCompositions,
        },
      }),
    ...(requiredIds && {
      requiredReplaysPassed: passedRequired === requiredIds.size,
    }),
  };
}
