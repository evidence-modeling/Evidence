import type { ScenarioRun } from '@evidence/desktop-contracts/story';
import type { ComparisonCase } from '@evidence/desktop-contracts/discussions';
import {
  compactCanonicalJson,
  equalJsonData,
  isRecord,
} from '@evidence/schema';
import {
  storyReplaySource,
  type FlowScenarioTrace,
} from '@evidence/model-core';
import {
  storyQueryPolicy,
  storyQueryScope,
  readStory,
} from '@evidence/desktop-feature-story';

type CompletedRun = Extract<ScenarioRun, { status: 'ok' }>;

export function scenarioReplayQuery(
  scope: {
    persistenceId?: string;
    rootPath: string;
    persistenceRevision: number;
    sourceDigest: string;
  },
  flowId: string,
  enabled: boolean,
  execution?: string,
) {
  const { persistenceId, rootPath, persistenceRevision: revision } = scope;
  return {
    ...storyQueryPolicy,
    queryKey: [
      ...storyQueryScope(persistenceId, rootPath, revision),
      'scenario-replay',
      flowId,
      scope.sourceDigest,
      execution,
    ],
    enabled,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      readStory(signal, () =>
        window.evidenceAPI.story.rehearse({ rootPath, revision, flowId }),
      ),
  };
}

export function changedScenarioOutput(
  differences: readonly { ref: { id: string }; field: string }[],
  observation?: { id: string; field: string },
) {
  const inputs = new Set(
    differences.flatMap(({ ref, field }) =>
      field.startsWith('input.') ? [`${ref.id}/${field.slice(6)}`] : [],
    ),
  );
  return differences.some(({ ref, field }) =>
    observation &&
    (ref.id !== observation.id || field !== `values.${observation.field}`)
      ? false
      : field.startsWith('values.')
        ? !inputs.has(`${ref.id}/${field.slice(7)}`)
        : field === 'result' ||
          field === 'status' ||
          field === 'passed' ||
          field === 'requestTransitions',
  );
}

export function scenarioSummary(
  run: {
    passed: boolean;
    verificationStatus?: string;
    gaps: readonly { code: string }[];
  },
  changed?: boolean,
) {
  if (run.gaps.some(({ code }) => code === 'unsupported_what_if'))
    return '当前模型无法表达这项变化';
  if (run.gaps.some(({ code }) => code === 'missing_evidence'))
    return '缺少演练所需的凭证';
  if (run.gaps.some(({ code }) => code === 'rule_rejected'))
    return '规则拒绝了这一步';
  if (run.verificationStatus === 'narrative_only') return '仅叙述，未执行';
  if (!run.passed) return '未能完成演练';
  if (changed === undefined) return '模型回放通过';
  return changed ? '算出了变化结果' : '此次演练输出没有变化';
}

export function scenarioOutputAt(
  run: CompletedRun,
  item: Pick<ComparisonCase, 'storyId' | 'stepRef' | 'field'>,
) {
  const key = `${item.storyId}/${item.stepRef}`;
  for (const { ref, field, value } of run.sources) {
    if (ref.kind !== 'step' || ref.id !== key) continue;
    if (field === `values.${item.field}`) return value;
    if (
      field === 'result' &&
      isRecord(value) &&
      Object.hasOwn(value, item.field)
    )
      return value[item.field];
  }
  return undefined;
}

export function scenarioInputIdentity(flow: FlowScenarioTrace, target: string) {
  const steps = new Map(flow.steps.map((step) => [step.ref, step]));
  const fixtures = new Map(
    flow.fixtures.map((fixture) => [fixture.ref, fixture]),
  );
  const refs = new Set([target]);
  const inputs = [];
  for (const ref of refs) {
    const step = steps.get(ref);
    if (step) {
      const { objectRef, actorRef, targetActorRef, asOf, basedOn } = step;
      const values = storyReplaySource(step)?.values;
      inputs.push([
        ref,
        objectRef,
        actorRef,
        targetActorRef ?? null,
        asOf ?? null,
        basedOn,
        values ?? null,
      ]);
      for (const parent of basedOn) refs.add(parent);
    } else {
      const fixture = fixtures.get(ref);
      if (!fixture) continue;
      inputs.push([
        ref,
        fixture.objectRef,
        storyReplaySource(fixture)?.values ?? null,
        fixture.dependsOn,
      ]);
      for (const parent of fixture.dependsOn) refs.add(parent);
    }
  }
  return compactCanonicalJson(inputs);
}

export function caseResult(run: ScenarioRun | undefined, item: ComparisonCase) {
  if (!run) return { label: '尚未核对' };
  if (run.status !== 'ok') return { label: run.reason };
  if (!run.passed) return { label: scenarioSummary(run) };
  const actual = scenarioOutputAt(run, item);
  if (actual === undefined) return { label: '未观察到该输出，尚未核对' };
  return {
    label: equalJsonData(item.expected, actual)
      ? '符合独立预期'
      : item.use === 'regression'
        ? '回归不符'
        : '独立例不符',
    actual,
  };
}

export function sharedScenarioCalls(
  flows: readonly FlowScenarioTrace[],
  cases: readonly ComparisonCase[],
) {
  const templates = new Map<string, Map<string, Set<string>>>();
  for (const item of cases) {
    const source = flows
      .find(({ flowId }) => flowId === item.storyId)
      ?.steps.find(({ ref }) => ref === item.stepRef);
    if (!source || source.objectRef !== item.entityId) continue;
    const steps =
      templates.get(source.storyId) ?? new Map<string, Set<string>>();
    const fields = steps.get(source.stepId) ?? new Set<string>();
    fields.add(item.field);
    steps.set(source.stepId, fields);
    templates.set(source.storyId, steps);
  }
  return flows.flatMap((flow) =>
    flow.steps.flatMap((step) => {
      if (!step.referenceCall && !step.callStack?.length) return [];
      const fields = templates.get(step.storyId)?.get(step.stepId);
      return fields ? [{ flow, step, fields }] : [];
    }),
  );
}

function sameObservation(a: ComparisonCase, b: ComparisonCase) {
  return (
    a.id !== b.id &&
    a.storyId === b.storyId &&
    a.stepRef === b.stepRef &&
    a.entityId === b.entityId &&
    a.field === b.field &&
    a.inputIdentity === b.inputIdentity
  );
}

function sameConditions(a: ComparisonCase, b: ComparisonCase) {
  return (
    a.subject === b.subject &&
    a.period === b.period &&
    a.currency === b.currency &&
    a.unit === b.unit &&
    a.trigger === b.trigger &&
    a.completion === b.completion
  );
}

export function expectationsConflict(a: ComparisonCase, b: ComparisonCase) {
  return (
    sameObservation(a, b) &&
    sameConditions(a, b) &&
    !equalJsonData(a.expected, b.expected)
  );
}

export function ambiguousConditions(a: ComparisonCase, b: ComparisonCase) {
  return sameObservation(a, b) && !sameConditions(a, b);
}
