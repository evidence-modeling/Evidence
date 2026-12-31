import type { StoryExecutionPlan } from '../story/executionPlan.js';
import { selectStoryPlans } from '../story/selectStoryPlans.js';
import {
  issueFacts,
  mapPathRefs,
  type IssueFacts,
} from '../story/issueFacts.js';
import { operationOwners } from '../story/storyOperations.js';
import { isDomainParticipant } from '../queries/domainParticipant.js';
import {
  equalJsonData,
  expectedStoryRejectionStatus,
  type DomainModelDocument,
  type DomainStoryAST,
  type StoryFixtureAST,
  type StoryProvenance,
  type StoryStepAST,
  type EntityAST,
  type RuleAST,
} from '@evidence/schema';
import {
  isStoryWorkObject,
  isStoryEvidenceSlot,
} from '../queries/storyWorkObject.js';
import {
  storyLineage,
  storyRehearsalValues,
  type StoryCallFrame,
  type StoryFactOrigin,
} from '../queries/storyLineage.js';
import { resolveJourneyLineage } from '../queries/journeyLineage.js';
import { createDomainGraph, type DomainGraph } from '../model/graph.js';
import { projectRehearsalFacts } from './rehearsalFacts.js';
import { storyStepInstanceId } from './storyStepInstanceId.js';
import { digestOf } from '../validation/modelDigest.js';
import type { FmCheckReport } from '../validation/fmCheck.js';
import type {
  FlowFixtureTrace,
  FlowScenarioTrace,
  FlowStepTrace,
  StepFingerprintInput,
} from './types.js';

export const computeStepHash = ({
  entityId,
  entityKind,
  actorRef,
  activity,
  targetActorRef,
  asOf,
  basedOn,
  values,
  derivedAssertions,
}: StepFingerprintInput): string =>
  digestOf({
    entityId,
    entityKind,
    actorRef,
    activity,
    targetActorRef,
    asOf,
    basedOn,
    values,
    derivedAssertions,
  });
export interface ResolvedStoryStep extends StoryStepAST {
  callStack?: readonly StoryCallFrame[];
  storyId: string;
  ref: string;
  origin: StoryFactOrigin;
  prerequisiteAlias?: string;
  instanceLabel?: string;
  actorInstanceName?: string;
  recipientInstanceName?: string;
  instanceOverrideFields?: readonly string[];
  instanceClock?: true;
}

export interface ResolvedStoryFixture extends StoryFixtureAST {
  callStack?: readonly StoryCallFrame[];
  storyId: string;
  ref: string;
  origin: StoryFactOrigin;
  provenance?: StoryProvenance;
  prerequisiteAlias?: string;
  dependsOn: string[];
}

// Keep authored spelling and the scoped resolver off the serialized trace.
const referenceOrigins = new WeakMap<
  ResolvedStoryStep | ResolvedStoryFixture,
  {
    authored: StoryStepAST | StoryFixtureAST;
    resolve: (ref: string) => string;
  }
>();

export const storyReferenceOrigin = (
  source: ResolvedStoryStep | ResolvedStoryFixture,
) => referenceOrigins.get(source);

// Execution needs the authored inputs and captures, independently of the read projection.
const replaySteps = new WeakMap<FlowStepTrace, ResolvedStoryStep>();
const replayFixtures = new WeakMap<FlowFixtureTrace, ResolvedStoryFixture>();

export function storyReplaySource(
  trace: FlowStepTrace,
): ResolvedStoryStep | undefined;
export function storyReplaySource(
  trace: FlowFixtureTrace,
): ResolvedStoryFixture | undefined;
export function storyReplaySource(trace: FlowStepTrace | FlowFixtureTrace) {
  return 'stepId' in trace ? replaySteps.get(trace) : replayFixtures.get(trace);
}

// Copy JSON values as we remap them; editor drafts can contain proxies that
// structuredClone cannot copy. Each replay must own its nested sample data.
function replaceReplayIds(
  value: unknown,
  ids?: ReadonlyMap<string, string>,
): unknown {
  if (typeof value === 'string') return ids?.get(value) ?? value;
  if (Array.isArray(value))
    return value.map((item) => replaceReplayIds(item, ids));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        replaceReplayIds(item, ids),
      ]),
    );
  return value;
}

export interface ResolvedStoryLineage {
  steps: ResolvedStoryStep[];
  fixtures: ResolvedStoryFixture[];
  exception?: true;
}

function expand(
  lineage: ReturnType<typeof storyLineage> & { exception?: true },
  entities: ReadonlyMap<string, EntityAST>,
  rules: readonly RuleAST[],
  fixturesOnly = false,
): ResolvedStoryLineage {
  const sharedSeeds = new Map<string, ResolvedStoryFixture>();
  const redirects = new Map<string, string>();
  const replayIdByRef = new Map<
    string,
    readonly [authored: string, replayed: string]
  >();
  const dependenciesByRef = new Map<string, readonly string[]>();
  const fixtures: ResolvedStoryFixture[] = [];
  for (const { fixture, resolveRef, ...owner } of lineage.fixtures) {
    const resolve = (ref: string) =>
      redirects.get(resolveRef(ref)) ?? resolveRef(ref);
    const seed = {
      ...fixture,
      ...owner,
      values: replaceReplayIds(fixture.values) as StoryFixtureAST['values'],
      dependsOn: (fixture.dependsOn ?? []).map(resolve),
      ...(fixture.pathParameters && {
        pathParameters: mapPathRefs(fixture.pathParameters, resolve),
      }),
    };
    const authoredId = seed.values.id;
    const previous =
      typeof authoredId === 'string' ? sharedSeeds.get(authoredId) : undefined;
    if (
      previous &&
      previous.workObjectRef === seed.workObjectRef &&
      equalJsonData(seed.values, previous.values) &&
      equalJsonData(seed.dependsOn, previous.dependsOn) &&
      equalJsonData(seed.pathParameters, previous.pathParameters)
    ) {
      // Sharing a replay fixture must not erase either author's simulation mark.
      if (seed.provenance) previous.provenance = seed.provenance;
      redirects.set(seed.ref, previous.ref);
      continue;
    }
    if (typeof authoredId === 'string') {
      if (previous && owner.prerequisiteAlias) {
        const replayId = storyStepInstanceId(seed.ref, {});
        replayIdByRef.set(seed.ref, [authoredId, replayId]);
        seed.values.id = replayId;
      } else sharedSeeds.set(authoredId, seed);
    }
    fixtures.push(seed);
    referenceOrigins.set(seed, { authored: fixture, resolve });
    dependenciesByRef.set(seed.ref, [
      ...seed.dependsOn,
      ...Object.values(seed.pathParameters ?? {}).map(({ stepRef }) => stepRef),
    ]);
  }
  if (fixturesOnly) return { steps: [], fixtures };
  // The runner binds replayed IDs to actual response IDs. Follow resolved refs
  // rather than the display alias, which is shared by nested replay instances.
  const idsFor = (ref: string, value: unknown) => {
    const ids = new Map<string, string>();
    const ambiguous = new Set<string>();
    const pending = new Set(dependenciesByRef.get(ref));
    for (const dependency of pending) {
      for (const parent of dependenciesByRef.get(dependency) ?? [])
        pending.add(parent);
      const pair = replayIdByRef.get(dependency);
      if (!pair) continue;
      const [original, replayed] = pair;
      if (ids.has(original) && ids.get(original) !== replayed)
        ambiguous.add(original);
      ids.set(original, replayed);
    }
    for (const original of ambiguous) ids.delete(original);
    if (typeof value === 'string')
      ids.set(value, replayIdByRef.get(ref)?.[1] ?? value);
    return ids;
  };
  const steps = lineage.steps.map(
    ({ step, resolveRef, rehearsal, cast, ...owner }, index) => {
      const resolve = (ref: string) =>
        redirects.get(resolveRef(ref)) ?? resolveRef(ref);
      const dependencies = (step.basedOn ?? []).map(resolve);
      const pathParameters = mapPathRefs(step.pathParameters, resolve);
      dependenciesByRef.set(owner.ref, [
        ...dependencies,
        ...Object.values(pathParameters ?? {}).map(({ stepRef }) => stepRef),
      ]);
      const values = rehearsal
        ? storyRehearsalValues(
            { step, rehearsal },
            entities.get(step.workObjectRef),
            rules,
          )
        : step.values;
      if (owner.prerequisiteAlias && typeof values.id === 'string')
        replayIdByRef.set(owner.ref, [
          values.id,
          storyStepInstanceId(owner.ref, {}),
        ]);
      // Without replay identities, traversing ancestors cannot change any value.
      const ids = replayIdByRef.size ? idsFor(owner.ref, values.id) : undefined;
      const actorInstanceName = cast?.find(
        ({ roleRef }) => roleRef === step.actorRef,
      )?.name;
      const recipientInstanceName = cast?.find(
        ({ roleRef }) => roleRef === step.targetActorRef,
      )?.name;
      const result = {
        ...step,
        ...owner,
        ...(step.uses && { uses: { ...step.uses } }),
        ...(step.deniedActorRefs && {
          deniedActorRefs: [...step.deniedActorRefs],
        }),
        ...(step.sourceDefaults && {
          sourceDefaults: [...step.sourceDefaults],
        }),
        ...(actorInstanceName && { actorInstanceName }),
        ...(recipientInstanceName && { recipientInstanceName }),
        ...(rehearsal?.values && {
          instanceOverrideFields: Object.keys(rehearsal.values),
        }),
        ...(rehearsal &&
          (rehearsal.overriddenClock || rehearsal.timeShiftMs) && {
            instanceClock: true as const,
          }),
        sequence: index + 1,
        values: replaceReplayIds(values, ids) as StoryStepAST['values'],
        basedOn: dependencies,
        ...(step.expect && {
          expect: replaceReplayIds(step.expect, ids) as StoryStepAST['expect'],
        }),
        ...(pathParameters && { pathParameters }),
      };
      referenceOrigins.set(result, { authored: step, resolve });
      return result;
    },
  );
  return {
    steps,
    fixtures,
    ...(lineage.exception && { exception: lineage.exception }),
  };
}

export const resolveStory = (
  model: DomainModelDocument,
  storyId: string,
  facts?: ReadonlyMap<string, IssueFacts>,
) => expandStory(model, storyId, false, facts);

function expandStory(
  model: DomainModelDocument,
  story: string | DomainStoryAST,
  fixturesOnly = false,
  facts?: ReadonlyMap<string, IssueFacts>,
) {
  const entities = new Map(model.entities.map((entity) => [entity.id, entity]));
  let stories = facts ?? issueFacts(model, entities);
  const storyId = typeof story === 'string' ? story : story.id;
  // The canvas can preview local fixtures before this story joins the graph.
  if (typeof story !== 'string' && !stories.has(storyId)) {
    const {
      forkedFrom: _fork,
      prerequisites: _prerequisites,
      ...local
    } = story;
    stories = new Map([[storyId, local]]);
  }
  const lineage = storyLineage(
    stories,
    storyId,
    undefined,
    undefined,
    fixturesOnly ? undefined : entities,
  );
  return expand(lineage, entities, model.rules, fixturesOnly);
}
export function resolveJourney(
  model: DomainModelDocument,
  journeyId: string,
  facts?: ReadonlyMap<string, IssueFacts>,
) {
  const entities = new Map(model.entities.map((entity) => [entity.id, entity]));
  return expand(
    resolveJourneyLineage(model, journeyId, facts, entities),
    entities,
    model.rules,
  );
}
export const resolveStorySteps = (
  model: DomainModelDocument,
  storyId: string,
) => resolveStory(model, storyId).steps;
export const resolveStoryFixtures = (
  model: DomainModelDocument,
  story: string | DomainStoryAST,
) => expandStory(model, story, true).fixtures;

const unique = (values: (string | undefined)[]): string[] =>
  [
    ...new Set(values.filter((value): value is string => value !== undefined)),
  ].sort();
/** Reuse findings across authored flows and repeated instances of the same work object. */
export function indexAuthoredTraceGaps(
  graph: DomainGraph,
  report?: Pick<FmCheckReport, 'gaps'>,
): (entityId: string) => readonly string[] {
  const gapsBySubject = new Map<string, string[]>();
  for (const gap of report?.gaps ?? []) {
    const subject = gap.split(':', 1)[0]!;
    const gaps = gapsBySubject.get(subject);
    if (gaps) gaps.push(gap);
    else gapsBySubject.set(subject, [gap]);
  }
  const noGaps: readonly string[] = [];
  if (!gapsBySubject.size) return () => noGaps;
  const byEntity = new Map<string, readonly string[]>();
  return (entityId) => {
    const cached = byEntity.get(entityId);
    if (cached) return cached;
    const entity = graph.getEntity(entityId);
    if (!entity || !isStoryWorkObject(entity)) return noGaps;
    const subjects = unique([
      entityId,
      entity.contextRef,
      ...(entity.attributes ?? []).map(({ name }) => `${entityId}.${name}`),
    ]);
    const gaps = unique(
      subjects.flatMap((key) => gapsBySubject.get(key) ?? []),
    );
    byEntity.set(entityId, gaps);
    return gaps;
  };
}

export function simulationRefs({ fixtures, steps }: ResolvedStoryLineage) {
  const groups = [fixtures, steps];
  let simulated: Set<string> | undefined;
  for (const facts of groups)
    for (const fact of facts)
      if (fact.provenance === 'simulation')
        (simulated ??= new Set()).add(fact.ref);
  if (!simulated) return;

  // Values carried forward or calculated from simulated ancestors remain simulated.
  // Rehearsal evaluates receipts against these same causal and path-parameter inputs.
  const dependents = new Map<string, string[]>();
  const link = (parent: string, child: string) => {
    const children = dependents.get(parent);
    if (children) children.push(child);
    else dependents.set(parent, [child]);
  };
  for (const facts of groups) {
    for (const fact of facts) {
      for (const parent of 'sequence' in fact ? fact.basedOn : fact.dependsOn)
        link(parent, fact.ref);
      for (const { stepRef } of Object.values(fact.pathParameters ?? {}))
        link(stepRef, fact.ref);
    }
  }
  for (const ref of simulated)
    for (const child of dependents.get(ref) ?? []) simulated.add(child);
  return simulated;
}

/** Only evidence appears on the receipt surface, but its keys and parents
 * belong to the full execution, not a second replay of the source template. */
export function planIssueLineage(
  plan: StoryExecutionPlan,
): ResolvedStoryLineage {
  if (plan.graph) return plan.graph;
  const steps: ResolvedStoryStep[] = [];
  for (const row of plan.rows) {
    const { step, issue, storyId, stepId, ref } = row;
    if ('workObjectRef' in step || step.operation !== 'issue') continue;
    const resolved: ResolvedStoryStep = {
      ...(issue ?? {
        activity: step.activity,
        asOf: step.asOf,
        targetActorRef: step.targetActorRef,
        narration: step.narration,
        expect: step.expect,
        deniedActorRefs: step.deniedActorRefs,
        values: step.values ?? {},
        origin: 'local',
      }),
      storyId,
      id: stepId,
      ref,
      actorRef: row.actorRef,
      workObjectRef: row.entityRef,
      sequence: steps.length + 1,
      basedOn: [...new Set([...row.basedOn, ...Object.values(row.uses)])],
      pathParameters: row.pathParameters,
      ...(row.instanceLabel && { instanceLabel: row.instanceLabel }),
      ...(step.uses && { uses: row.uses }),
      ...((step.provenance || row.provenance === 'simulation') && {
        provenance: 'simulation',
      }),
    };
    steps.push(resolved);
  }
  return { steps, fixtures: steps.length ? [...plan.program().fixtures] : [] };
}

export function resolveStoryTraces(
  model: DomainModelDocument,
  report?: Pick<FmCheckReport, 'gaps'>,
  domainGraph = createDomainGraph(model),
  rootId?: string,
): FlowScenarioTrace[] {
  const entities = new Map(model.entities.map((entity) => [entity.id, entity]));
  // Whole-model traces must surface invalid targets, not silently omit them
  // as non-issuances. Resolving a single root does not validate unrelated drafts.
  const ownerOf = operationOwners(
    model.stories,
    model.entities,
    model.relationships,
    entities,
  );
  const plans = selectStoryPlans(model, { rootId });
  const stories = new Map(model.stories.map((story) => [story.id, story]));
  const stepGaps = indexAuthoredTraceGaps(domainGraph, report);
  const entries = plans.flatMap((plan) => {
    const { source, storyId: flowId } = plan;
    let resolved: ResolvedStoryLineage;
    if (plan.diagnostics.length) {
      for (const scene of source.scenes)
        for (const step of scene.steps)
          if (step.kind === 'operation') ownerOf(source, step);
      // A rejected write has no receipt. A local draft can still show what
      // was authored after it, with the original (now unavailable) references.
      // Never infer a failed call's expansion or expose this as review evidence.
      if (
        !plan.composite &&
        plan.diagnostics.every(({ code }) => code === 'unresolved_binding') &&
        source.scenes[0]!.steps.some(
          (step) =>
            step.kind === 'operation' &&
            step.operation.action === 'create' &&
            expectedStoryRejectionStatus(step) !== undefined &&
            isStoryWorkObject(entities.get(step.objectRef)),
        )
      ) {
        resolved = resolveStory(model, flowId);
        resolved.steps = resolved.steps.filter(
          (step) => expectedStoryRejectionStatus(step) === undefined,
        );
      } else {
        if (rootId !== undefined)
          throw new Error(
            plan.diagnostics.map(({ message }) => message).join('\n'),
          );
        return [];
      }
    } else resolved = planIssueLineage(plan);
    if (!resolved.steps.length) return [];
    const story = source.composition
      ? stories.get(source.composition.rootStoryRef)!
      : source;
    return [{ story, plan, resolved }];
  });
  return entries.map(({ story, plan, resolved }) => {
    const { source, storyId: flowId, title } = plan;
    const journey = !!source.composition;
    const aliases = new Map<string, string>();
    for (const row of plan.rows)
      if (row.alias !== `${row.storyId}#${row.stepId}`)
        aliases.set(row.ref, row.alias);
    const simulation =
      source.provenance === 'simulation' || story.provenance === 'simulation';
    const simulated = simulation ? undefined : simulationRefs(resolved);
    const rehearsal = projectRehearsalFacts(domainGraph, resolved, true);
    const fixtures = resolved.fixtures.map((fixture): FlowFixtureTrace => {
      const entity = entities.get(fixture.workObjectRef);
      if (!isDomainParticipant(entity, entities))
        throw new Error(
          `Unknown fixture work object '${fixture.workObjectRef}' at '${fixture.ref}'`,
        );
      const trace: FlowFixtureTrace = {
        ...((simulation || simulated?.has(fixture.ref)) && {
          provenance: 'simulation',
        }),
        storyId: fixture.storyId,
        fixtureId: fixture.id,
        ref: fixture.ref,
        origin: fixture.origin,
        prerequisiteAlias: fixture.prerequisiteAlias,
        entityId: entity.id,
        entityLabel: entity.label,
        dependsOn: [
          ...new Set([
            ...fixture.dependsOn,
            ...Object.values(fixture.pathParameters ?? {}).map(
              (p) => p.stepRef,
            ),
          ]),
        ],
        values: fixture.values,
      };
      replayFixtures.set(trace, fixture);
      return trace;
    });
    const steps = resolved.steps.map((step): FlowStepTrace => {
      const entity = entities.get(step.workObjectRef);
      if (!isStoryWorkObject(entity))
        throw new Error(
          `Unknown work object '${step.workObjectRef}' at '${step.ref}'`,
        );
      const input: StepFingerprintInput = {
        entityId: entity.id,
        entityKind: entity.kind,
        actorRef: step.actorRef,
        activity: step.activity,
        targetActorRef: step.targetActorRef,
        asOf: step.asOf,
        basedOn: [
          ...new Set([
            ...step.basedOn,
            ...Object.values(step.pathParameters ?? {}).map((p) => p.stepRef),
          ]),
        ],
        values: step.values,
        derivedAssertions: step.expect,
      };
      const { values, receiptFields } = rehearsal.get(step.ref)!;
      const { actorInstanceName, recipientInstanceName } = step;
      const trace: FlowStepTrace = {
        ...input,
        ...((simulation || simulated?.has(step.ref)) && {
          provenance: 'simulation',
        }),
        values,
        ...(receiptFields && { receiptFields }),
        sequence: step.sequence,
        storyId: step.storyId,
        stepId: step.id,
        ...(aliases.has(step.ref) && { alias: aliases.get(step.ref) }),
        ...(step.callStack && { callStack: step.callStack }),
        ref: step.ref,
        origin: step.origin,
        prerequisiteAlias: step.prerequisiteAlias,
        ...(step.instanceLabel && { instanceLabel: step.instanceLabel }),
        ...(actorInstanceName && { actorInstanceName }),
        ...(recipientInstanceName && { recipientInstanceName }),
        stepHash: computeStepHash(input),
        entityLabel: entity.label,
        contextRef: entity.contextRef,
        responsibleRoleRef:
          entity.category === 'evidence'
            ? entity.responsibleRoleRef
            : undefined,
        narration: step.narration,
        gaps: stepGaps(entity.id),
      };
      replaySteps.set(trace, step);
      return trace;
    });
    return {
      source: 'authored',
      flowId,
      flowTitle: title,
      ...((simulation || simulated?.size) && {
        provenance: 'simulation' as const,
      }),
      ...(journey && { journey: true }),
      ...(journey &&
        (resolved.exception ||
          steps.some((step) => stories.get(step.storyId)?.forkedFrom)) && {
          exception: true,
        }),
      ...(!journey &&
        (Object.keys(source.inputs).length ||
          steps.some((step) =>
            isStoryEvidenceSlot(entities.get(step.entityId)),
          )) && { fragment: true }),
      kind: story.kind ?? 'primary',
      primaryContextRef:
        story.contextRef ??
        steps.find(({ origin }) => origin === 'local')?.contextRef,
      prerequisites: story.prerequisites?.map((edge) => ({ ...edge })),
      forkedFrom: story.forkedFrom && { ...story.forkedFrom },
      involvedContextRefs: unique(steps.map((s) => s.contextRef)),
      involvedRoleRefs: unique(
        steps.flatMap((step) => [
          step.actorRef,
          step.targetActorRef,
          step.responsibleRoleRef,
        ]),
      ),
      fixtures,
      steps,
      traceDigest: digestOf({
        ...(simulation && { provenance: 'simulation' }),
        ...(simulated && { simulated: [...simulated].sort() }),
        fixtures: fixtures.map(
          ({ storyId, fixtureId, entityId, dependsOn, values }) => [
            storyId,
            fixtureId,
            entityId,
            dependsOn,
            values,
          ],
        ),
        steps: steps.map((s) => [s.storyId, s.stepId, s.ref, s.stepHash]),
      }),
    };
  });
}
