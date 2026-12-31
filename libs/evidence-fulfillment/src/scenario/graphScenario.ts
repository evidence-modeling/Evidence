import {
  type RuleExecutionOutcome,
  createDomainGraph,
  resolveStory,
  resolveJourney,
  indexStoryBindings,
  storyEvidenceLocation,
  type ResolvedStoryFixture,
  type ResolvedStoryLineage,
  type ResolvedStoryStep,
  type StoryExecutionPlan,
  type StoryBindingDiagnostic,
  type StoryEvidenceEdge,
  type StoryEvidenceLocation,
  isDomainParticipant,
  isStoryWorkObject,
} from '@evidence/model-core';
import { type DomainModelDocument, equalJsonData } from '@evidence/schema';

import { unresolvedDispatch } from './offlineStorySession.js';
import { readResponsePath } from './responsePath.js';
import { createStoryReplay } from './storyReplay.js';
import type {
  DispatchResult,
  DynamicAffordance,
  RequestTransition,
} from '../runtime/types.js';

type DispatchFailure = Extract<DispatchResult, { ok: false }>;
type GapDetails = Partial<
  Record<
    number,
    | { kind: 'fixture'; ref: string }
    | ({ kind: 'dispatch'; incomplete?: true } & Pick<
        DispatchFailure,
        'code' | 'failedRuleRef' | 'capabilityRef'
      >)
  >
>;

export function dispatchGapDetail(failure: DispatchFailure) {
  return {
    kind: 'dispatch' as const,
    code: failure.code,
    ...(unresolvedDispatch(failure) && { incomplete: true as const }),
    failedRuleRef: failure.failedRuleRef,
    capabilityRef: failure.capabilityRef,
  };
}

export interface ScenarioEvaluation {
  ref: string;
  values: Record<string, unknown>;
  rules: RuleExecutionOutcome[];
  gaps: string[];
  /** Structured causes by gap index, when requested for failure comparison. */
  gapDetails?: GapDetails;
  status: number;
  rejectedByRuleRef?: string;
  evidence?: {
    location: StoryEvidenceLocation;
    instanceId?: string;
    parentInstanceIds: readonly string[];
    dependencies: readonly StoryEvidenceEdge[];
    requestTransitions?: readonly RequestTransition[];
  };
  bindingDiagnostic?: StoryBindingDiagnostic;
  nextAffordances: DynamicAffordance[];
}

export function resolveGraphScenario(
  model: DomainModelDocument,
  { source, storyId }: StoryExecutionPlan,
): ResolvedStoryLineage {
  return source.type === 'business_story'
    ? resolveJourney(model, storyId)
    : resolveStory(model, storyId);
}

export interface ScenarioOptions {
  includeGapDetails?: boolean;
  simulatedRefs?: ReadonlySet<string>;
}

export function evaluateGraphScenario(
  model: DomainModelDocument,
  plan: StoryExecutionPlan,
  {
    steps: resolved,
    fixtures,
  }: {
    steps: ResolvedStoryStep[];
    fixtures: ResolvedStoryFixture[];
  },
  options?: ScenarioOptions,
): readonly ScenarioEvaluation[] {
  const flowId = plan.storyId;
  const journey = plan.source.type === 'business_story';
  const firstUndated = resolved.findIndex((step) => !step.asOf);
  const steps = firstUndated < 0 ? resolved : resolved.slice(0, firstUndated);
  if (!steps.length) return [];
  const graph = createDomainGraph(model),
    entities = new Map(model.entities.map((e) => [e.id, e]));
  const simulatedRefs = options?.simulatedRefs;
  const simulated = simulatedRefs?.size ? new Set<string>() : undefined;
  const replay = createStoryReplay(
    graph,
    steps[0]!.asOf!,
    simulated && ((id) => simulated.has(id)),
  );
  const bindings = indexStoryBindings(graph, {
    flowId,
    ...(journey && { journey: true }),
    fixtures,
    steps,
  });
  const fixtureGaps: string[] = [];
  let fixtureGapDetails: GapDetails | undefined;
  for (const fixture of fixtures) {
    if (!isDomainParticipant(graph.getEntity(fixture.workObjectRef), entities))
      throw new Error(`Unknown fixture work object at '${fixture.ref}'`);
    try {
      replay.seedFixture(fixture);
      if (simulatedRefs?.has(fixture.ref))
        simulated?.add(replay.instances.get(fixture.ref)!);
    } catch (error) {
      if (options?.includeGapDetails)
        (fixtureGapDetails ??= {})[fixtureGaps.length] = {
          kind: 'fixture',
          ref: fixture.ref,
        };
      fixtureGaps.push(
        `领域前提 ${fixture.ref}：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return steps.map((step, index) => {
    if (!isStoryWorkObject(graph.getEntity(step.workObjectRef)))
      throw new Error(`Unknown work object at '${step.ref}'`);
    const {
      result: res,
      dependencies,
      parentInstanceIds,
      instanceId,
      issues,
      diagnosticRoute,
    } = replay.dispatchStep(step);
    if (res.ok && simulatedRefs?.has(step.ref))
      simulated?.add(res.instance.instanceId);
    const location = storyEvidenceLocation(step);
    const gaps = index === 0 ? fixtureGaps : [];
    let gapDetails = index === 0 ? fixtureGapDetails : undefined;
    if (!res.ok) {
      if (options?.includeGapDetails)
        (gapDetails ??= {})[gaps.length] = dispatchGapDetail(res);
      gaps.push(`HTTP ${res.status}。${res.message}`);
    }
    const values = res.ok ? res.instance.values : {};
    if (res.ok)
      for (const [name, value] of Object.entries(step.values))
        if (!equalJsonData(values[name], value))
          gaps.push(
            `【${graph.attribute(step.workObjectRef, name)?.label ?? name}】计算值与填写的预期值不一致。`,
          );
    const payload = res.ok
      ? {
          ...values,
          ...(res.instance.requestState && {
            requestState: res.instance.requestState,
          }),
        }
      : {
          status: res.status,
          code: res.code,
          capabilityRef: 'capabilityRef' in res ? res.capabilityRef : undefined,
          error:
            res.status === 422 && res.code !== 'capability.rejected'
              ? 'INVALID_INPUT'
              : res.code,
          failedRuleRef: res.failedRuleRef,
          message: res.message,
        };
    for (const [path, assertion] of Object.entries(step.expect ?? {})) {
      const actual = readResponsePath(payload, path);
      if (!equalJsonData(actual, assertion))
        gaps.push(`${path} 与填写的预期值不一致。`);
    }
    const source = res.ok ? res.instance.instanceId : parentInstanceIds.at(-1);
    const binding = res.ruleOutcomes.find(
      ({ ruleRef, bindingError }) =>
        bindingError && (res.ok || res.failedRuleRef === ruleRef),
    )?.bindingError;
    return {
      ref: step.ref,
      values,
      rules: res.ruleOutcomes,
      evidence: {
        location,
        ...(res.ok && { instanceId: res.instance.instanceId }),
        parentInstanceIds: res.ok ? res.instance.parentRefs : [],
        dependencies,
        ...(res.ok &&
          res.transitionedRequests.length > 0 && {
            requestTransitions: res.transitionedRequests,
          }),
      },
      ...((binding || issues.length) && {
        bindingDiagnostic: bindings.diagnose(step, {
          route: diagnosticRoute,
          issues,
          binding,
          instances: replay.instances,
          currentInstanceId: instanceId,
        }),
      }),
      status: res.status,
      ...(!res.ok &&
        res.failedRuleRef && { rejectedByRuleRef: res.failedRuleRef }),
      gaps,
      ...(gapDetails && { gapDetails }),
      nextAffordances: source
        ? replay.runtime.affordancesOf(source, step.actorRef, step.asOf)
        : [],
    };
  });
}
