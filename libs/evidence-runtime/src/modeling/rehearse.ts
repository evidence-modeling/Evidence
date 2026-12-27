import {
  evaluateScenario,
  rehearseAggregate,
  type ScenarioEvaluation,
} from '@evidence/fulfillment';
import {
  deriveStoryStepInputs,
  storyReplaySource,
  storyStepInstanceId,
  storyStepObservations,
  strictValidateDomainModel,
  validateStoryStepValues,
  type DomainGraph,
  type FlowScenarioTrace,
  type FlowStepTrace,
  type ResolvedStoryFixture,
  type ResolvedStoryStep,
} from '@evidence/model-core';
import type {
  ModelingRef,
  ModelingRequest,
  ModelingResponse,
} from '@evidence/protocol/modeling';
import {
  equalJsonData,
  isEvidenceEntity,
  isJsonValue,
  isStoryValueOfType,
  isTimestampText,
  type DomainModelDocument,
  type StoryFixtureAST,
  type StoryStepAST,
} from '@evidence/schema';
import { StoryReader } from '../storyService.js';

export interface RehearsalRefs {
  resolve(ref: ModelingRef): string | undefined;
  issue(kind: ModelingRef['kind'], key: string): ModelingRef;
}

type Request = Extract<ModelingRequest, { name: 'rehearse' }>['arguments'];
type Replay = Extract<ModelingResponse, { mode: 'replay' }>;
type Diff = Extract<ModelingResponse, { mode: 'what_if' }>['data']['diff'];
type Source = Replay['sources'][number];
type JsonValue = Source['value'];

// Qualified by the selected flow, not the author: a journey can call the same
// author more than once. A local step in its own story has one canonical key.
function occurrenceKey(flow: FlowScenarioTrace, traceRef: string): string {
  return !flow.journey && traceRef.startsWith(`${flow.flowId}#`)
    ? traceRef
    : `${flow.flowId}:${traceRef}`;
}

function inputsOf(graph: DomainGraph, step: ResolvedStoryStep) {
  const entity = graph.getEntity(step.workObjectRef)!;
  return deriveStoryStepInputs(
    entity,
    graph.rules(),
    graph.outgoing(entity.id),
    { get: graph.getEntity },
  );
}

function replayPrefix(
  doc: DomainModelDocument,
  flow: FlowScenarioTrace,
  graph: DomainGraph,
  steps: readonly ResolvedStoryStep[],
  omitted: ReadonlySet<string>,
) {
  // Reify the already expanded case so a change affects exactly one occurrence
  // of a delegated step, not every call of its author. The sandbox has no edits
  // to entities, rules, roles or relationships. Unavailable references still
  // point to the omitted fact; do not remove dependency edges to make it pass.
  const runId = flow.flowId;
  const localIds = new Map<string, string>();
  const localId = (ref: string) => {
    let id = localIds.get(ref);
    if (id === undefined) {
      id = `fact-${localIds.size + 1}`;
      localIds.set(ref, id);
    }
    return id;
  };
  const pathParameters = (
    paths: StoryStepAST['pathParameters'],
  ): StoryStepAST['pathParameters'] =>
    paths &&
    Object.fromEntries(
      Object.entries(paths).map(([name, source]) => [
        name,
        { ...source, stepRef: localId(source.stepRef) },
      ]),
    );
  const values = (source: ResolvedStoryStep | ResolvedStoryFixture) =>
    !Object.hasOwn(source.values, 'id') &&
    graph.attribute(source.workObjectRef, 'id') &&
    !graph.isAutomaticExpiryRecord(source.workObjectRef)
      ? { ...source.values, id: storyStepInstanceId(source.ref, source.values) }
      : source.values;
  const fixtures: StoryFixtureAST[] = flow.fixtures.flatMap((fixture) => {
    if (omitted.has(fixture.ref)) return [];
    const source = storyReplaySource(fixture)!;
    return [
      {
        id: localId(source.ref),
        workObjectRef: source.workObjectRef,
        values: values(source),
        dependsOn: source.dependsOn.map(localId),
        pathParameters: pathParameters(source.pathParameters),
      },
    ];
  });
  const replaySteps = steps.flatMap((step): StoryStepAST[] =>
    omitted.has(step.ref)
      ? []
      : [
          {
            id: localId(step.ref),
            sequence: step.sequence,
            actorRef: step.actorRef,
            activity: step.activity,
            workObjectRef: step.workObjectRef,
            targetActorRef: step.targetActorRef,
            asOf: step.asOf,
            basedOn: step.basedOn.map(localId),
            pathParameters: pathParameters(step.pathParameters),
            values: values(step),
            expect: step.expect,
          },
        ],
  );
  const authoredRefs = new Map(
    [...localIds].map(([ref, id]) => [`${runId}#${id}`, ref]),
  );
  const results = evaluateScenario(
    {
      ...doc,
      stories: [
        {
          type: 'story',
          id: runId,
          title: flow.flowTitle,
          kind: 'primary',
          primaryContextRef: flow.primaryContextRef!,
          steps: replaySteps,
          fixtures,
        },
      ],
      journeys: [],
    },
    runId,
  );
  return new Map(
    results.map((result) => [authoredRefs.get(result.ref)!, result]),
  );
}

const denied = (reason: string): ModelingResponse => ({
  status: 'denied',
  reason,
});

/** Replay an authorized, baseline-checked snapshot without persisting a variant. */
export function rehearse(
  doc: DomainModelDocument,
  args: Request,
  refs: RehearsalRefs,
): ModelingResponse {
  const key = refs.resolve(args.ref);
  if (!key) return denied('演练引用不可用。');
  const result = (
    summary: Pick<
      Replay,
      'passed' | 'compiledCount' | 'totalCount' | 'gaps' | 'sources'
    >,
    data: Replay['data'],
    diff: Diff = [],
  ): ModelingResponse => {
    const common = { status: 'ok', base: args.base, ...summary } as const;
    return args.mode === 'replay'
      ? { ...common, mode: 'replay', data }
      : { ...common, mode: 'what_if', data: { ...data, diff } };
  };
  const blocked = (
    code: string,
    message: string,
    steps: Replay['data']['steps'] = [],
    blockingRef: ModelingRef = args.ref,
  ) =>
    result(
      {
        passed: false,
        compiledCount: 0,
        totalCount: steps.length,
        gaps: [{ code, message, ref: blockingRef }],
        sources: [],
      },
      { steps, blockingRef },
    );

  const validation = strictValidateDomainModel(doc);
  if (!validation.valid)
    return blocked('invalid_model', '已存模型未通过校验，无法执行演练。');
  const { flows, graph } = new StoryReader(doc).index;
  const authored = flows.filter(({ source }) => source === 'authored');
  let flow =
    args.ref.kind === 'step'
      ? undefined
      : authored.find(
          (item) =>
            item.flowId === key &&
            (args.ref.kind === 'example' ||
              Boolean(item.journey) === (args.ref.kind === 'journey')),
        );
  let target: FlowStepTrace | undefined;
  if (!flow && (args.ref.kind === 'step' || args.ref.kind === 'example')) {
    const separator = key.indexOf(':');
    const flowId = key.slice(
      0,
      separator === -1 ? key.indexOf('#') : separator,
    );
    const traceRef = separator === -1 ? key : key.slice(separator + 1);
    const candidate = authored.find(({ flowId: id }) => id === flowId);
    if (candidate && (separator !== -1 || !candidate.journey)) {
      target = candidate.steps.find(({ ref }) => ref === traceRef);
      if (target) flow = candidate;
    }
  }
  if (!flow) {
    const journey = doc.journeys.find(({ id }) => id === key);
    return args.ref.kind === 'journey' && journey
      ? blocked('unavailable_journey', '已存旅程没有可执行的步骤。')
      : denied('演练引用不可用。');
  }
  const selected = flow;
  const journey =
    selected.journey && doc.journeys.find(({ id }) => id === selected.flowId);
  if (!selected.steps.length)
    return blocked('no_steps', '没有可执行的已存步骤。');
  const traces =
    target && target.sequence < selected.steps.length
      ? selected.steps.slice(0, target.sequence)
      : selected.steps;
  const stepRef = (ref: string) =>
    refs.issue('step', occurrenceKey(selected, ref));
  if (journey && journey.status === 'NEEDS_REBIND')
    return blocked(
      'unavailable_journey',
      '旅程需要重新绑定后才能演练。',
      traces.map(({ ref }) => ({ ref: stepRef(ref), passed: false })),
    );
  if (selected.fragment)
    return blocked(
      'unbound_story',
      '故事需要在绑定了前提和证据角色的旅程中演练。',
      traces.map(({ ref }) => ({ ref: stepRef(ref), passed: false })),
    );
  const original = traces.map((step) => storyReplaySource(step)!);
  const sourceRef = (ref: string) =>
    refs.issue('source', occurrenceKey(selected, ref));
  const varied = new Map<string, ResolvedStoryStep>();
  const omitted = new Set<string>();
  const changedFields = new Map<string, Set<string>>();
  if (args.mode === 'what_if') {
    const byRef = new Map(original.map((step) => [step.ref, step]));
    const fixtures = new Map(
      selected.fixtures.map((fixture) => [fixture.ref, fixture]),
    );
    const prefix = `${selected.flowId}:`;
    for (const change of args.changes) {
      const changeKey = refs.resolve(change.ref);
      const traceRef = changeKey?.startsWith(prefix)
        ? changeKey.slice(prefix.length)
        : changeKey &&
            !selected.journey &&
            changeKey.startsWith(`${selected.flowId}#`)
          ? changeKey
          : undefined;
      const step = traceRef === undefined ? undefined : byRef.get(traceRef);
      const allowed = step && (!target || step.ref === target.ref);
      if (change.kind === 'missing_evidence') {
        const fixture =
          change.ref.kind === 'source' &&
          traceRef !== undefined &&
          fixtures.get(traceRef);
        if (fixture && (!target || target.basedOn.includes(fixture.ref))) {
          omitted.add(fixture.ref);
        } else if (
          step &&
          isEvidenceEntity(graph.getEntity(step.workObjectRef)) &&
          (allowed ||
            (change.ref.kind === 'source' &&
              target?.basedOn.includes(step.ref)))
        ) {
          omitted.add(step.ref);
        } else return denied('只能从所选演练中省略已有的凭证或前提。');
        continue;
      }
      if (!allowed || !step || change.ref.kind === 'field')
        return denied('只能更改所选演练步骤的输入或时点。');
      const current = varied.get(step.ref) ?? step;
      if (change.kind === 'input') {
        const field = inputsOf(graph, step).find(
          ({ name }) => name === change.field,
        );
        if (!field || !isStoryValueOfType(change.value, field.valueType))
          return denied('只能更改类型正确的已声明调用方输入。');
        varied.set(step.ref, {
          ...current,
          values: { ...current.values, [field.name]: change.value },
        });
        let fields = changedFields.get(step.ref);
        if (!fields) changedFields.set(step.ref, (fields = new Set()));
        fields.add(field.name);
      } else {
        if (!isTimestampText(change.asOf))
          return denied('演练时点必须包含秒和时区。');
        varied.set(step.ref, { ...current, asOf: change.asOf });
      }
    }
    for (const [ref, variant] of varied) {
      const saved = byRef.get(ref)!;
      if (
        saved.asOf === variant.asOf &&
        equalJsonData(saved.values, variant.values)
      )
        varied.delete(ref);
      else if (omitted.has(ref)) return denied('同一凭证不能同时省略并更改。');
    }
  }

  if (journey?.prerequisites?.length) {
    for (const id of journey.prerequisites) {
      const prerequisite = doc.domainStories!.find((story) => story.id === id)!;
      try {
        rehearseAggregate(doc, prerequisite);
      } catch (error) {
        if (!(error instanceof Error) || !error.message.startsWith(`${id}#`))
          throw error;
        const failingStep = error.message.split(':', 1)[0]!;
        return blocked(
          'domain_prerequisite_failed',
          error.message,
          traces.map(({ ref }) => ({ ref: stepRef(ref), passed: false })),
          stepRef(failingStep),
        );
      }
    }
  }

  const baseline =
    traces === selected.steps
      ? new Map(
          evaluateScenario(doc, selected.flowId).map((item) => [
            item.ref,
            item,
          ]),
        )
      : replayPrefix(doc, selected, graph, original, new Set());
  const steps = varied.size
    ? original.map((step) => varied.get(step.ref) ?? step)
    : original;
  const outcomes =
    varied.size || omitted.size
      ? replayPrefix(doc, selected, graph, steps, omitted)
      : baseline;
  const diff: Diff = [];
  const gaps: Replay['gaps'] = [];
  const sources: Source[] = [];
  const addDiff = (
    ref: ModelingRef,
    field: string,
    before: unknown,
    after: unknown,
  ) => {
    if (equalJsonData(before, after)) return;
    const old = isJsonValue(before) ? (before as JsonValue) : undefined;
    const next = isJsonValue(after) ? (after as JsonValue) : undefined;
    if (old !== undefined && next !== undefined)
      diff.push({ kind: 'updated', ref, field, before: old, after: next });
    else if (old !== undefined)
      diff.push({ kind: 'removed', ref, field, before: old });
    else if (next !== undefined)
      diff.push({ kind: 'added', ref, field, after: next });
  };
  const addSource = (ref: ModelingRef, field: string, value: unknown) => {
    if (isJsonValue(value))
      sources.push({ ref, field, value: value as JsonValue });
  };
  const earlier = new Map<string, ResolvedStoryStep>();
  const supplied = new Set<string>();
  let blockingRef: ModelingRef | undefined;
  let compiledCount = 0;
  const verdicts = steps.map((step, i) => {
    const ref = stepRef(step.ref);
    const actual = outcomes.get(step.ref);
    const addGap = (code: string, message: string) =>
      gaps.push({ code, message, ref });
    const gapCount = gaps.length;
    if (omitted.has(step.ref))
      addGap('missing_evidence', '此凭证在隔离演练中缺失。');
    else if (!step.asOf) addGap('missing_as_of', '尚未设定本步的演练时点。');
    else if (graph.getEntity(step.workObjectRef)?.category === 'role')
      addGap('unbound_step', '证据角色尚未绑定到可执行的凭证。');
    else {
      const entity = graph.getEntity(step.workObjectRef)!;
      for (const issue of validateStoryStepValues(
        inputsOf(graph, step),
        step.values,
        storyStepObservations(entity, graph.rules(), graph),
      ))
        addGap(issue.kind, issue.message);
      const dependencies = traces[i]!.basedOn;
      if (
        dependencies.some((parent) => {
          const before = earlier.get(parent)?.asOf;
          return (
            before !== undefined && Date.parse(before) > Date.parse(step.asOf!)
          );
        })
      )
        addGap('causal_clock', '演练时点早于前置凭证。');
      if (actual) {
        for (const message of actual.gaps) addGap('execution_failed', message);
        for (const rule of actual.rules) {
          if (rule.error) addGap('rule_failed', rule.error);
          if (isJsonValue(rule.value))
            addSource(refs.issue('rule', rule.ruleRef), 'outcome', {
              step: ref,
              value: rule.value,
            });
        }
        addSource(ref, 'status', actual.status);
        if (actual.rejectedByRuleRef)
          addSource(
            ref,
            'rejectedBy',
            refs.issue('rule', actual.rejectedByRuleRef),
          );
        for (const [field, value] of Object.entries(actual.values))
          addSource(ref, `values.${field}`, value);
        for (const parent of dependencies) supplied.add(parent);
      } else if (!blockingRef)
        addGap('not_executed', '该步骤未在演练引擎中执行。');
      addSource(ref, 'asOf', step.asOf);
      if (dependencies.length)
        addSource(ref, 'basedOn', dependencies.map(sourceRef));
    }
    earlier.set(step.ref, step);
    if (args.mode === 'what_if') {
      for (const field of changedFields.get(step.ref) ?? [])
        addDiff(
          ref,
          `input.${field}`,
          original[i]!.values[field],
          step.values[field],
        );
      addDiff(ref, 'asOf', original[i]!.asOf, step.asOf);
      if (omitted.has(step.ref)) addDiff(ref, 'evidence', true, undefined);
      const before = baseline.get(step.ref);
      addDiff(ref, 'status', before?.status, actual?.status);
      const fields = new Set([
        ...Object.keys(before?.values ?? {}),
        ...Object.keys(actual?.values ?? {}),
      ]);
      for (const field of fields)
        addDiff(
          ref,
          `values.${field}`,
          before?.values[field],
          actual?.values[field],
        );
      const ruleValues = (item: ScenarioEvaluation | undefined) =>
        new Map(item?.rules.map(({ ruleRef, value }) => [ruleRef, value]));
      const priorRules = ruleValues(before);
      const nextRules = ruleValues(actual);
      for (const rule of new Set([...priorRules.keys(), ...nextRules.keys()]))
        addDiff(
          ref,
          `rules.${rule}`,
          priorRules.get(rule),
          nextRules.get(rule),
        );
    }
    const passed =
      !blockingRef &&
      actual !== undefined &&
      actual.status >= 200 &&
      actual.status < 300 &&
      gaps.length === gapCount;
    if (passed) compiledCount++;
    else blockingRef ??= ref;
    return { ref, passed };
  });
  for (let i = selected.fixtures.length - 1; i >= 0; i--) {
    const fixture = selected.fixtures[i]!;
    if (omitted.has(fixture.ref)) {
      addDiff(sourceRef(fixture.ref), 'evidence', true, undefined);
    } else if (supplied.has(fixture.ref)) {
      addSource(sourceRef(fixture.ref), 'values', fixture.values);
      for (const parent of fixture.dependsOn) supplied.add(parent);
    }
  }
  return result(
    {
      passed: !blockingRef,
      compiledCount,
      totalCount: verdicts.length,
      gaps,
      sources,
    },
    { steps: verdicts, ...(blockingRef && { blockingRef }) },
    diff,
  );
}
