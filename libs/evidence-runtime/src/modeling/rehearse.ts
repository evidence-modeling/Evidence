import {
  evaluateGraphScenario,
  evaluateScenario,
  rehearsePlan,
  type ScenarioEvaluation,
  type StoryRehearsal,
  type StoryRehearsalOptions,
  type StoryRehearsalResult,
} from '@evidence/fulfillment';
import {
  createStoryIndex,
  deriveStoryStepInputs,
  matchesRuleBinding,
  storyExecutionPlans,
  storyStepInstanceId,
  storyStepObservations,
  strictValidateDomainModel,
  validateStoryStepValues,
  type DomainGraph,
  type FlowScenarioTrace,
  type FlowStepTrace,
  type ResolvedStoryFixture,
  type ResolvedStoryStep,
  type StoryIndex,
} from '@evidence/model-core';
import type {
  ModelingBase,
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
import type { StoryInputField } from '@evidence/model-core/change-plan';
import { findOccurrence, occurrenceKey } from './inspectEvidence.js';
import { SourceStories } from './sourceStories.js';

/** Only a trusted host can supply a policy. This is not part of a model or tool request. */
export type EntitlementPolicy = StoryRehearsalOptions['authorizeEntitlement'];

export interface RehearsalRefs {
  sourceStories?(doc: DomainModelDocument, base: ModelingBase): SourceStories;
  resolve(ref: ModelingRef): string | undefined;
  issue(kind: ModelingRef['kind'], key: string): ModelingRef;
}

type Request = Extract<ModelingRequest, { name: 'rehearse' }>['arguments'];
type Replay = Extract<ModelingResponse, { mode: 'replay' }>;
type RehearsalGap = Replay['gaps'][number] & {
  ruleRef?: string;
  dispatchKey?: string;
  dispatchRejection?: true;
  input?: StoryInputField;
};
export type SnapshotReplayResult = Omit<Replay, 'gaps'> & {
  gaps: RehearsalGap[];
};
export interface SnapshotReplay {
  valid: boolean;
  index: StoryIndex | undefined;
  readonly sources: SourceStories;
  replay(
    kind: 'story' | 'journey',
    id: string,
  ): SnapshotReplayResult | undefined;
}
type RehearsalResponse =
  | Exclude<ModelingResponse, Replay>
  | SnapshotReplayResult;
type Diff = Extract<ModelingResponse, { mode: 'what_if' }>['data']['diff'];
type Source = Replay['sources'][number];
type JsonValue = Source['value'];

/** Use the same scene bindings for preflight, published checks and follow-up replay. */
export function replayFlowsFor(
  candidate: DomainModelDocument | SourceStories,
  affected: ReadonlySet<string>,
  requiredIds?: ReadonlySet<string>,
) {
  if (!affected.size) return [];
  const plans =
    candidate instanceof SourceStories
      ? candidate.plans
      : storyExecutionPlans(candidate);
  const helpers = new Set<string>();
  for (const { authored, storyId } of plans)
    if (!authored && affected.has(storyId)) helpers.add(storyId);
  const bound = new Set<string>();
  const stories = [];
  const journeys = [];
  for (const plan of plans) {
    const { authored, source } = plan;
    if (!authored || source.type !== 'business_story') continue;
    if (
      !affected.has(source.id) &&
      (!helpers.size || !plan.rows.some(({ storyId }) => helpers.has(storyId)))
    )
      continue;
    const { id, title } = source;
    for (const { storyId } of plan.rows) bound.add(storyId);
    if (source.assembly) journeys.push({ kind: 'journey' as const, id, title });
    else stories.push({ kind: 'story' as const, id, title });
  }
  // Input fragments run in their actual scenes unless explicitly required alone.
  for (const { authored, source } of plans) {
    if (!authored || source.type === 'business_story') continue;
    const { id, title, inputs } = source;
    if (
      affected.has(id) &&
      (!bound.has(id) || requiredIds?.has(id) || !Object.keys(inputs).length)
    )
      stories.push({ kind: 'story' as const, id, title });
  }
  return [...stories, ...journeys];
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

/** A collection member is not a prerequisite required to address or emit the consumer. */
function collectionMember(
  graph: DomainGraph,
  consumer: ResolvedStoryStep,
  evidence: ResolvedStoryStep,
): boolean {
  const source = evidence.workObjectRef;
  const target = consumer.workObjectRef;
  if (
    Object.values(consumer.pathParameters ?? {}).some(
      ({ stepRef }) => stepRef === evidence.ref,
    ) ||
    graph
      .attributesOf(target)
      .some(
        ({ source: field }) =>
          field?.kind === 'reference' && field.entityRef === source,
      ) ||
    graph
      .outgoing(target)
      .some(
        (edge) =>
          edge.targetRef === source &&
          edge.targetCardinality?.min === 1 &&
          edge.targetCardinality.max === 1,
      )
  )
    return false;
  let many = false;
  for (const rule of graph.rules()) {
    if (
      rule.target?.entityRef !== target &&
      rule.trigger?.subjectRef !== target
    )
      continue;
    for (const binding of Object.values(rule.bindings)) {
      if (
        !('ref' in binding) ||
        !matchesRuleBinding(graph, source, binding.ref)
      )
        continue;
      if (binding.cardinality !== 'many') return false;
      many = true;
    }
  }
  return many;
}

function replayPrefix(
  doc: DomainModelDocument,
  flow: FlowScenarioTrace,
  graph: DomainGraph,
  seeds: readonly ResolvedStoryFixture[],
  steps: readonly ResolvedStoryStep[],
  omitted: ReadonlySet<string>,
  options?: {
    detached?: ReadonlyMap<string, ReadonlySet<string>>;
    affected?: ReadonlySet<string>;
    simulatedRefs?: ReadonlySet<string>;
  },
) {
  // Reify the expanded case, so an overlay affects the selected occurrence, not
  // the author or another call. Keep required dependency edges to missing facts.
  const runId = flow.flowId;
  const { detached, affected, simulatedRefs } = options ?? {};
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
  const fixtures: StoryFixtureAST[] = seeds.flatMap((source) => {
    if (omitted.has(source.ref)) return [];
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
            basedOn: step.basedOn
              .filter((ref) => !detached?.get(step.ref)?.has(ref))
              .map(localId),
            pathParameters: pathParameters(step.pathParameters),
            values: values(step),
            expect: affected?.has(step.ref) ? undefined : step.expect,
          },
        ],
  );
  const authoredRefs = new Map(
    [...localIds].map(([ref, id]) => [`${runId}#${id}`, ref]),
  );
  let replaySimulatedRefs: Set<string> | undefined;
  if (simulatedRefs)
    for (const [ref, original] of authoredRefs)
      if (simulatedRefs.has(original))
        (replaySimulatedRefs ??= new Set()).add(ref);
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
      businessStories: [],
      readStories: [],
      domainStories: [],
      storyCatalog: undefined,
    },
    runId,
    { includeGapDetails: true, simulatedRefs: replaySimulatedRefs },
  );
  return new Map(
    results.map((result) => [authoredRefs.get(result.ref)!, result]),
  );
}

function observationValue(output: StoryRehearsalResult['result']) {
  if (output === undefined) return;
  const value =
    'kind' in output
      ? { ...output.data, status: output.status }
      : 'id' in output
        ? { ...output.data, id: output.id }
        : output.map(({ data, id }) => ({ ...data, id }));
  return isJsonValue(value) ? value : undefined;
}

function collectObservation(
  sources: Source[],
  ref: ModelingRef,
  { result, provenance }: StoryRehearsalResult,
) {
  const value = observationValue(result);
  if (value !== undefined)
    sources.push({ ref, field: 'result', value, provenance });
  else if (result === undefined)
    sources.push({ ref, field: 'operation', value: 'delete', provenance });
}

const denied = (reason: string) => ({ status: 'denied' as const, reason });

/** Private keys stay inside this snapshot; never add candidate handles to the live reference table. */
export function createSnapshotReplay(
  doc: DomainModelDocument,
  base: ModelingBase,
  authorizeEntitlement?: EntitlementPolicy,
): SnapshotReplay {
  const { valid } = strictValidateDomainModel(doc);
  let index: StoryIndex | undefined;
  const getIndex = () =>
    valid ? (index ??= createStoryIndex(doc)) : undefined;
  let sources: SourceStories | undefined;
  const getSources = () => (sources ??= new SourceStories(doc));
  const refs: RehearsalRefs = {
    sourceStories: getSources,
    issue: (kind, id) => ({ kind, id }),
    resolve: ({ id }) => id,
  };
  return {
    valid,
    get index() {
      return getIndex();
    },
    get sources() {
      return getSources();
    },
    replay(kind: 'story' | 'journey', id: string) {
      const result = runRehearsal(
        doc,
        { mode: 'replay', base, ref: { kind, id } },
        refs,
        getIndex,
        'snapshot',
        authorizeEntitlement,
      );
      if (!('mode' in result) || result.mode !== 'replay') return;
      return result;
    },
  };
}

/** Replay an authorized, baseline-checked snapshot without persisting a variant. */
export function rehearse(
  doc: DomainModelDocument,
  args: Request,
  refs: RehearsalRefs,
  readIndex?: () => StoryIndex,
  authorizeEntitlement?: EntitlementPolicy,
): ModelingResponse {
  return runRehearsal(doc, args, refs, readIndex, 'live', authorizeEntitlement);
}

function runRehearsal(
  doc: DomainModelDocument,
  args: Request,
  refs: RehearsalRefs,
  readIndex: (() => StoryIndex | undefined) | undefined,
  visibility: 'snapshot' | 'live',
  authorizeEntitlement?: EntitlementPolicy,
): RehearsalResponse {
  const collectSources = visibility === 'live';
  const key = refs.resolve(args.ref);
  if (!key) return denied('演练引用不可用。');
  let includesSimulation = args.mode === 'what_if';
  const result = (
    summary: Pick<
      SnapshotReplayResult,
      'compiledCount' | 'totalCount' | 'gaps' | 'sources'
    > & { verificationStatus: StoryRehearsal['status'] },
    data: Replay['data'],
    diff: Diff = [],
  ): RehearsalResponse => {
    const common = {
      status: 'ok',
      passed: summary.verificationStatus === 'passed',
      base: args.base,
      ...(includesSimulation && { provenance: 'simulation' as const }),
      ...summary,
    } as const;
    return args.mode === 'replay'
      ? { ...common, mode: 'replay', data }
      : { ...common, mode: 'what_if', data: { ...data, diff } };
  };
  const blocked = (
    code: string,
    message: string,
    steps: Replay['data']['steps'] = [],
    blockingRef: ModelingRef = args.ref,
    verificationStatus: 'failed' | 'incomplete' = 'incomplete',
  ) =>
    result(
      {
        verificationStatus,
        compiledCount: steps.reduce((n, step) => n + Number(step.passed), 0),
        totalCount: steps.length,
        gaps: [{ code, message, ref: blockingRef }],
        sources: [],
      },
      { steps, blockingRef },
    );

  // A standalone caller may pass a mutable draft. Only reuse plans alongside
  // a host-provided index for the same immutable snapshot.
  const index =
    visibility === 'live' && !strictValidateDomainModel(doc).valid
      ? undefined
      : readIndex
        ? readIndex()
        : createStoryIndex(doc);
  if (!index) return blocked('invalid_model', '模型未通过校验，无法执行演练。');
  const sourcesIndex =
    (readIndex && refs.sourceStories?.(doc, args.base)) ??
    new SourceStories(doc);
  const occurrence =
    args.ref.kind === 'step' || args.ref.kind === 'example'
      ? sourcesIndex.occurrence(key)
      : undefined;
  const path =
    occurrence?.path ??
    (args.ref.kind === 'step' ? undefined : sourcesIndex.path(key));
  if (path) {
    const { flow, plan } = path;
    if (
      (args.ref.kind === 'journey' || args.ref.kind === 'story') &&
      (args.ref.kind === 'journey') !==
        (flow.type === 'business_story' && !!flow.assembly)
    )
      return denied('演练引用不可用。');
    const diagnostic = plan.diagnostics[0];
    if (diagnostic) return blocked(diagnostic.code, diagnostic.message);
    const omit: string[] = [];
    if (args.mode === 'what_if') {
      for (const change of args.changes) {
        if (change.kind !== 'missing_evidence')
          return blocked(
            'unsupported_what_if',
            '故事源推演只支持省略签发的凭证。',
          );
        const changeKey = refs.resolve(change.ref);
        const changed = changeKey
          ? sourcesIndex.occurrence(changeKey)
          : undefined;
        if (
          !changed ||
          changed.path !== path ||
          changed.item.step.operation !== 'issue'
        )
          return denied('只能省略所选故事中的签发凭证。');
        if (omit.includes(changed.item.ref))
          return denied('同一凭证不能重复省略。');
        omit.push(changed.item.ref);
      }
    }
    const options = {
      storyId: flow.id,
      through: occurrence?.item.ref,
      // Use the same transport slots as acceptance only for explicitly simulated stories.
      useActorSlots:
        plan.route !== 'graph' &&
        flow.type === 'business_story' &&
        flow.provenance === 'simulation',
      authorizeEntitlement,
    } as const;
    type Read = NonNullable<Replay['data']['steps'][number]['read']>;
    const reads = new Map<string, Read>();
    const rejections: RehearsalGap[] = [];
    const refOf = (sceneId: string, stepId: string) =>
      refs.issue('step', path.steps.get(`${sceneId}#${stepId}`)!.key);
    const observe: StoryRehearsalOptions['onStep'] = (
      { step, scene, target, parent, entitlement },
      result,
      { effects },
    ) => {
      // Even an expected denial must stay visible to approval. A new unauthorized
      // actor cannot reuse the previous actor's denial as a regression baseline.
      const denial = effects.dispatch;
      if (
        visibility === 'snapshot' &&
        step.operation === 'issue' &&
        denial &&
        !denial.ok &&
        denial.code === 'role.forbidden'
      ) {
        const ref = `${scene.id}#${step.id}`;
        rejections.push({
          code: 'execution_failed',
          message: `HTTP ${denial.status}。${denial.message}`,
          ref:
            flow.id === scene.id
              ? refs.issue('step', ref)
              : refOf(scene.id, step.id),
          dispatchRejection: true,
          ruleRef: denial.failedRuleRef,
          dispatchKey: JSON.stringify([
            denial.code,
            denial.status,
            denial.capabilityRef,
            [step.actorRef, step.evidenceRef],
          ]),
        });
      }
      if ((step.operation !== 'read' && step.operation !== 'list') || !result)
        return;
      const resource = 'entityRef' in step ? step.entityRef : step.evidenceRef;
      const instance = target ?? parent;
      reads.set(`${scene.id}#${step.id}`, {
        role: index.graph.getEntity(step.actorRef)?.label ?? step.actorRef,
        ...(effects.actor && { actor: effects.actor }),
        resource: index.graph.getEntity(resource)?.label ?? resource,
        scope: step.scope,
        ...(instance && { target: instance.id }),
        ...(entitlement && { entitlement: entitlement.id }),
        ...(step.asOf && { asOf: step.asOf }),
        result:
          'kind' in result
            ? {
                kind: 'rejected',
                status: result.status,
                ...(effects.readDenial && { reason: effects.readDenial }),
                ...(typeof result.data?.code === 'string' && {
                  code: result.data.code,
                }),
              }
            : 'id' in result
              ? { kind: 'allowed' }
              : { kind: 'collection', count: result.length },
      });
    };
    const replay = rehearsePlan(
      doc,
      {
        ...options,
        omit,
        onStep:
          plan.route !== 'graph' && args.mode === 'replay'
            ? observe
            : undefined,
      },
      sourcesIndex.set,
      plan,
    );
    includesSimulation ||=
      replay.provenance === 'simulation' ||
      ('provenance' in flow && flow.provenance === 'simulation');
    const gaps: RehearsalGap[] = replay.gaps.map(
      ({ code, message, sceneId, stepId }) => ({
        code,
        message,
        ref: sceneId && stepId ? refOf(sceneId, stepId) : args.ref,
      }),
    );
    gaps.push(...rejections);
    const complete = new Map(
      replay.results.map((item) => [`${item.sceneId}#${item.stepId}`, item]),
    );
    const steps = replay.steps.map(({ sceneId, stepId }) => {
      const key = `${sceneId}#${stepId}`;
      const read = reads.get(key);
      return {
        ref: refOf(sceneId, stepId),
        passed: complete.has(key),
        ...(read && { read }),
      };
    });
    const sources: Source[] = [];
    const diff: Diff = [];
    if (args.mode === 'what_if') {
      if (gaps.some(({ code }) => code === 'unsupported_what_if'))
        return denied('只能省略所选演练范围内的签发凭证。');
      if (gaps.some(({ code }) => code === 'missing_evidence')) {
        const baseline = rehearsePlan(doc, options, sourcesIndex.set, plan);
        for (const item of baseline.results) {
          const id = `${item.sceneId}#${item.stepId}`;
          const ref = refOf(item.sceneId, item.stepId);
          if (omit.includes(id)) {
            diff.push({
              kind: 'removed',
              ref,
              field: 'evidence',
              before: true,
            });
            continue;
          }
          const actual = complete.get(id);
          if (!actual) {
            diff.push({
              kind: 'updated',
              ref,
              field: 'passed',
              before: true,
              after: false,
            });
            continue;
          }
          const before = observationValue(item.result);
          const after = observationValue(actual.result);
          if (
            before !== undefined &&
            after !== undefined &&
            !equalJsonData(before, after)
          )
            diff.push({ kind: 'updated', ref, field: 'result', before, after });
        }
      }
    } else if (collectSources) {
      for (const item of replay.results)
        collectObservation(sources, refOf(item.sceneId, item.stepId), item);
    }
    const verificationStatus = rejections.length ? 'failed' : replay.status;
    return result(
      {
        verificationStatus,
        compiledCount: replay.results.length - rejections.length,
        totalCount: steps.length,
        gaps,
        sources,
      },
      {
        steps,
        ...(verificationStatus !== 'passed' &&
          verificationStatus !== 'narrative_only' && {
            blockingRef: gaps[0]?.ref ?? args.ref,
          }),
      },
      diff,
    );
  }
  const { flows, graph } = index;
  const authored = flows.filter(
    ({ source, flowId }) =>
      source === 'authored' && sourcesIndex.root(flowId)?.route === 'graph',
  );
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
    const occurrence = findOccurrence(authored, key);
    if (occurrence && 'stepId' in occurrence.fact) {
      target = occurrence.fact;
      flow = occurrence.flow;
    }
  }
  if (!flow) {
    const source = sourcesIndex.root(key)?.source;
    return args.ref.kind === 'journey' &&
      source?.type === 'business_story' &&
      source.assembly
      ? blocked('unavailable_journey', '旅程没有可执行的步骤。')
      : denied('演练引用不可用。');
  }
  const selected = flow;
  const plan = sourcesIndex.root(selected.flowId)!;
  const diagnostic = plan.diagnostics[0];
  if (diagnostic) return blocked(diagnostic.code, diagnostic.message);
  const lineage = plan.graph!;
  if (!lineage.steps.length) return blocked('no_steps', '没有可执行的步骤。');
  const boundary = target
    ? lineage.steps.findIndex(({ ref }) => ref === target.ref)
    : lineage.steps.length - 1;
  if (boundary < 0) return denied('演练引用不可用。');
  const original =
    boundary + 1 === lineage.steps.length
      ? lineage.steps
      : lineage.steps.slice(0, boundary + 1);
  const prerequisiteCount = plan.rows.length - lineage.steps.length;
  const rows =
    !prerequisiteCount && original === lineage.steps
      ? plan.rows
      : plan.rows.slice(prerequisiteCount, prerequisiteCount + original.length);
  const stepRef = (ref: string) =>
    refs.issue('step', occurrenceKey(selected, ref));
  if (selected.fragment)
    return blocked(
      'unbound_story',
      '故事需要在绑定了前提和证据角色的旅程中演练。',
      rows.map(({ ref }) => ({ ref: stepRef(ref), passed: false })),
    );
  const sourceRef = (ref: string) =>
    refs.issue('source', occurrenceKey(selected, ref));
  const varied = new Map<string, ResolvedStoryStep>();
  const omitted = new Set<string>();
  const changedFields = new Map<string, Set<string>>();
  const affected = new Set<string>();
  const optionalOmissions = new Set<string>();
  const detached = new Map<string, Set<string>>();
  if (args.mode === 'what_if') {
    const byRef = new Map(original.map((step) => [step.ref, step]));
    const fixtures = new Map(
      selected.fixtures.map((fixture) => [fixture.ref, fixture]),
    );
    const ancestors = target && new Set([target.ref]);
    if (ancestors) {
      const dependencies = new Map<string, readonly string[]>([
        ...rows.map(({ ref, dependencies }) => [ref, dependencies] as const),
        ...selected.fixtures.map(
          ({ ref, dependsOn }) => [ref, dependsOn] as const,
        ),
      ]);
      for (const ref of ancestors)
        for (const parent of dependencies.get(ref) ?? []) ancestors.add(parent);
    }
    const changedTimes = new Set<string>();
    for (const change of args.changes) {
      const changeKey = refs.resolve(change.ref);
      const occurrence = changeKey && findOccurrence(authored, changeKey);
      const traceRef =
        occurrence && occurrence.flow === selected
          ? occurrence.fact.ref
          : undefined;
      if (traceRef === undefined || (ancestors && !ancestors.has(traceRef)))
        return denied('只能更改所选演练范围内的已存实例。');
      const step = byRef.get(traceRef);
      if (change.kind === 'missing_evidence') {
        if (omitted.has(traceRef)) return denied('同一凭证不能重复省略。');
        if (
          (change.ref.kind === 'source' && fixtures.has(traceRef)) ||
          (step && isEvidenceEntity(graph.getEntity(step.workObjectRef)))
        )
          omitted.add(traceRef);
        else return denied('只能从所选演练中省略已有的凭证或前提。');
        continue;
      }
      if (!step || change.ref.kind === 'field')
        return denied('只能更改所选演练步骤的输入或时点。');
      const current = varied.get(step.ref) ?? step;
      if (change.kind === 'input') {
        const field =
          inputsOf(graph, step).find(({ name }) => name === change.field) ??
          storyStepObservations(
            graph.getEntity(step.workObjectRef)!,
            graph.rules(),
            graph,
          ).find(
            ({ name, source }) =>
              source &&
              name === change.field &&
              Object.hasOwn(step.values, name),
          );
        if (!field || !isStoryValueOfType(change.value, field.valueType))
          return denied('只能更改类型正确的已声明输入或已存观测值。');
        if (changedFields.get(step.ref)?.has(field.name))
          return denied('同一字段不能重复更改。');
        varied.set(step.ref, {
          ...current,
          values: { ...current.values, [field.name]: change.value },
        });
        let fields = changedFields.get(step.ref);
        if (!fields) changedFields.set(step.ref, (fields = new Set()));
        fields.add(field.name);
      } else {
        if (changedTimes.has(step.ref))
          return denied('同一步骤时点不能重复更改。');
        changedTimes.add(step.ref);
        if (!isTimestampText(change.asOf))
          return denied('演练时点必须包含秒和时区。');
        varied.set(step.ref, { ...current, asOf: change.asOf });
      }
    }
    for (const [ref, variant] of varied) {
      const saved = byRef.get(ref)!;
      if (omitted.has(ref)) return denied('同一凭证不能同时省略并更改。');
      if (
        saved.asOf === variant.asOf &&
        equalJsonData(saved.values, variant.values)
      )
        varied.delete(ref);
    }
    for (const ref of omitted) {
      const evidence = byRef.get(ref);
      if (!evidence) continue;
      const consumers = rows.filter(
        (row) => row.dependencies.includes(ref) && !omitted.has(row.ref),
      );
      for (const row of consumers) {
        const consumer = byRef.get(row.ref)!;
        if (!collectionMember(graph, consumer, evidence)) continue;
        let edges = detached.get(consumer.ref);
        if (!edges) detached.set(consumer.ref, (edges = new Set()));
        edges.add(ref);
      }
      if (
        consumers.length &&
        consumers.every((consumer) => detached.get(consumer.ref)?.has(ref))
      )
        optionalOmissions.add(ref);
    }
    for (const ref of [...varied.keys(), ...omitted]) affected.add(ref);
    for (const fixture of selected.fixtures)
      if (fixture.dependsOn.some((ref) => affected.has(ref)))
        affected.add(fixture.ref);
    for (const step of rows)
      if (step.dependencies.some((ref) => affected.has(ref)))
        affected.add(step.ref);
  }

  const sources: Source[] = [];
  const prerequisites: Replay['data']['steps'] = [];
  if (prerequisiteCount) {
    const prefix = rehearsePlan(
      doc,
      { storyId: plan.storyId, through: plan.rows[prerequisiteCount - 1]!.ref },
      sourcesIndex.set,
      plan,
    );
    const observed = new Map(
      prefix.results.map((item) => [`${item.sceneId}#${item.stepId}`, item]),
    );
    for (let i = 0; i < prerequisiteCount; i++) {
      const row = plan.rows[i]!;
      const ref = refs.issue('step', row.instanceId);
      const item = observed.get(row.ref);
      prerequisites.push({ ref, passed: !!item });
      if (item && collectSources) collectObservation(sources, ref, item);
    }
    if (!prefix.passed) {
      const gap = prefix.gaps[0]!;
      return blocked(
        'domain_prerequisite_failed',
        gap.message,
        [
          ...prerequisites,
          ...rows.map(({ ref }) => ({ ref: stepRef(ref), passed: false })),
        ],
        prerequisites.find((step) => !step.passed)?.ref,
        prefix.status === 'failed' ? 'failed' : 'incomplete',
      );
    }
  }

  let simulatedRefs: Set<string> | undefined;
  for (const { ref, provenance } of selected.steps)
    if (provenance) (simulatedRefs ??= new Set()).add(ref);
  for (const { ref, provenance } of selected.fixtures)
    if (provenance) (simulatedRefs ??= new Set()).add(ref);
  includesSimulation ||=
    !!simulatedRefs &&
    (rows.some(({ ref }) => simulatedRefs.has(ref)) ||
      selected.fixtures.some(({ provenance }) => provenance === 'simulation'));
  const baseline =
    original === lineage.steps
      ? new Map(
          evaluateGraphScenario(doc, plan, lineage, {
            includeGapDetails: true,
            simulatedRefs,
          }).map((item) => [item.ref, item]),
        )
      : replayPrefix(
          doc,
          selected,
          graph,
          lineage.fixtures,
          original,
          new Set(),
          {
            simulatedRefs,
          },
        );
  const steps = varied.size
    ? original.map((step) => varied.get(step.ref) ?? step)
    : original;
  const outcomes =
    varied.size || omitted.size
      ? replayPrefix(doc, selected, graph, lineage.fixtures, steps, omitted, {
          detached,
          affected,
          simulatedRefs,
        })
      : baseline;
  const diff: Diff = [];
  const gaps: RehearsalGap[] = [];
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
  const addSource = (
    provenance: Source['provenance'],
    ref: ModelingRef,
    field: string,
    value: unknown,
    fieldLabel?: string,
    valueType?: string,
  ) => {
    if (isJsonValue(value))
      sources.push({
        ref,
        field,
        value: value as JsonValue,
        ...(fieldLabel && { fieldLabel }),
        ...(valueType && { valueType }),
        ...(provenance && { provenance }),
      });
  };
  const earlier = new Map<string, ResolvedStoryStep>();
  const supplied = new Set<string>();
  let blockingRef: ModelingRef | undefined;
  let blockedStatus: 'failed' | 'incomplete' = 'incomplete';
  let compiledCount = prerequisites.length;
  const verdicts = steps.flatMap((step, i) => {
    const provenance = simulatedRefs?.has(step.ref) ? 'simulation' : undefined;
    const ref = stepRef(step.ref);
    const actual = outcomes.get(step.ref);
    if (optionalOmissions.has(step.ref)) {
      addDiff(ref, 'evidence', true, undefined);
      return [];
    }
    const addGap = (
      code: string,
      message: string,
      details?: Pick<
        RehearsalGap,
        'ruleRef' | 'dispatchKey' | 'dispatchRejection' | 'ref' | 'input'
      >,
    ) =>
      gaps.push({
        code,
        message,
        ref,
        ...(visibility === 'snapshot' && details),
      });
    const gapCount = gaps.length;
    let evaluated = false;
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
        addGap(
          issue.kind,
          issue.message,
          visibility === 'snapshot' && issue.kind !== 'invalid'
            ? {
                input: entity.attributes?.find(
                  ({ name }) => name === issue.name,
                ) ?? { name: issue.name },
              }
            : undefined,
        );
      const dependencies = rows[i]!.dependencies.filter(
        (parent) => !detached.get(step.ref)?.has(parent),
      );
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
        evaluated = gaps.length === gapCount;
        for (const [index, message] of actual.gaps.entries()) {
          const detail = actual.gapDetails?.[index];
          if (detail?.kind === 'fixture') {
            addGap('execution_failed', message, { ref: sourceRef(detail.ref) });
          } else if (detail?.kind === 'dispatch') {
            // Authorization and rule rejection have identities independent of
            // their display text. Generic problem codes can cover many causes.
            const cause =
              detail.code === 'role.forbidden' && !detail.failedRuleRef
                ? [step.actorRef, step.workObjectRef]
                : (detail.code === 'guard.rejected' ||
                      detail.code === 'invariant.violated') &&
                    detail.failedRuleRef
                  ? undefined
                  : message;
            addGap('execution_failed', message, {
              ruleRef: detail.failedRuleRef,
              ...((detail.code === 'role.forbidden' ||
                detail.code === 'guard.rejected' ||
                detail.code === 'invariant.violated') && {
                dispatchRejection: true,
              }),
              dispatchKey: JSON.stringify([
                detail.code,
                actual.status,
                detail.capabilityRef,
                cause,
              ]),
            });
          } else addGap('execution_failed', message);
        }
        for (const rule of actual.rules)
          if (rule.error)
            addGap('rule_failed', rule.error, { ruleRef: rule.ruleRef });
        if (collectSources) {
          const binding = actual.bindingDiagnostic;
          if (binding) {
            addSource(provenance, ref, 'bindingDiagnostic', {
              issues: binding.issues,
              ...(binding.binding && { binding: binding.binding }),
              candidates: binding.candidates.map(
                ({ entityRef, instanceId, references }) => ({
                  entityRef,
                  ...(instanceId && { instanceId }),
                  references,
                }),
              ),
            });
          }
          const transitions = actual.evidence?.requestTransitions;
          const transitionProvenance = transitions?.some(
            ({ provenance }) => provenance,
          )
            ? 'simulation'
            : provenance;
          if (transitions?.length)
            addSource(
              transitionProvenance,
              ref,
              'requestTransitions',
              transitions,
            );
          for (const rule of actual.rules) {
            if (isJsonValue(rule.value))
              addSource(
                provenance ?? rule.provenance,
                refs.issue('rule', rule.ruleRef),
                'outcome',
                { step: ref, value: rule.value },
              );
          }
          addSource(transitionProvenance, ref, 'status', actual.status);
          if (actual.rejectedByRuleRef)
            addSource(
              provenance,
              ref,
              'rejectedBy',
              refs.issue('rule', actual.rejectedByRuleRef),
            );
          for (const [field, value] of Object.entries(actual.values)) {
            const attribute = graph.attribute(step.workObjectRef, field);
            addSource(
              provenance,
              ref,
              `values.${field}`,
              value,
              attribute?.label,
              attribute?.valueType,
            );
          }
          for (const parent of dependencies) supplied.add(parent);
        }
      } else if (!blockingRef)
        addGap('not_executed', '该步骤未在演练引擎中执行。');
      if (collectSources) {
        addSource(provenance, ref, 'asOf', step.asOf, undefined, 'timestamp');
        if (dependencies.length)
          addSource(provenance, ref, 'basedOn', dependencies.map(sourceRef));
      }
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
      addDiff(
        ref,
        'requestTransitions',
        before?.evidence?.requestTransitions,
        actual?.evidence?.requestTransitions,
      );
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
    else if (!blockingRef) {
      // Only the first blocker determines the verdict. Missing fixtures or
      // bindings can cause subsequent operations to fail as a consequence.
      blockingRef = ref;
      const cause = actual?.gapDetails?.[0];
      if (
        evaluated &&
        cause?.kind !== 'fixture' &&
        !cause?.incomplete &&
        !actual?.bindingDiagnostic
      )
        blockedStatus = 'failed';
    }
    return [{ ref, passed }];
  });
  for (let i = selected.fixtures.length - 1; collectSources && i >= 0; i--) {
    const fixture = selected.fixtures[i]!;
    if (omitted.has(fixture.ref)) {
      addDiff(sourceRef(fixture.ref), 'evidence', true, undefined);
    } else if (supplied.has(fixture.ref)) {
      addSource(
        fixture.provenance,
        sourceRef(fixture.ref),
        'values',
        fixture.values,
      );
      for (const parent of fixture.dependsOn) supplied.add(parent);
    }
  }
  return result(
    {
      verificationStatus:
        blockingRef || !compiledCount ? blockedStatus : 'passed',
      compiledCount,
      totalCount: prerequisites.length + verdicts.length,
      gaps,
      sources,
    },
    {
      steps: prerequisites.length ? [...prerequisites, ...verdicts] : verdicts,
      ...(blockingRef && { blockingRef }),
    },
    diff,
  );
}
