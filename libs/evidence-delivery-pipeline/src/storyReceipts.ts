import type {
  EvidenceFactInstance,
  FactInstance,
  StoryRehearsal,
  StoryRehearsalOptions,
} from '@evidence/fulfillment';
import {
  computeStepHash,
  digestOf,
  nearestSourceFact,
  projectStoryFacts,
  resolveRuleBindings,
  traceReceiptDerivation,
  type DomainGraph,
  type FlowFixtureTrace,
  type FlowReadinessInput,
  type FlowStepTrace,
  type StoryExecutionPlan,
  type StoryExecutionRow,
  type StoryScene,
} from '@evidence/model-core';
import { canonicalStepRef, equalJsonData } from '@evidence/schema';

interface Output {
  stepRef: string;
  instanceId: string;
  entityRef: string;
  values: Readonly<Record<string, unknown>>;
  parents: Output[];
}

/** A dispatch can also see seeds. They participate in rule binding, but have no replay anchor. */
function observedFields(
  graph: DomainGraph,
  output: Output,
  fact: EvidenceFactInstance,
  ancestors: readonly FactInstance[],
) {
  const upstream = new Set(output.parents);
  for (const prior of upstream)
    for (const parent of prior.parents) upstream.add(parent);
  const byId = Map.groupBy(upstream, (source) => source.instanceId);
  const sourceOf = (parent: FactInstance) => {
    const matches = byId.get(parent.instanceId);
    if (matches?.length !== 1) return;
    const source = matches[0]!;
    if (
      source.entityRef === parent.entityRef &&
      Object.entries(parent.values).every(([name, value]) =>
        equalJsonData(source.values[name], value),
      )
    )
      return source;
    return undefined;
  };
  const parents = new Map(
    ancestors.map((parent) => [parent.instanceId, parent]),
  );
  const inputs = ancestors.filter(
    (parent) => parent.entityRef !== fact.entityRef,
  );
  inputs.push(fact);
  const anchored = inputs.flatMap((parent) => {
    const source = parent === fact ? output : sourceOf(parent);
    return source ? [{ ...parent, stepRef: source.stepRef }] : [];
  });
  const fields: Record<
    string,
    NonNullable<FlowStepTrace['receiptFields']>[string]
  > = Object.create(null);
  for (const name of Object.keys(fact.values)) {
    const rule = graph.derivationRule(fact.entityRef, name);
    if (rule) {
      const bindings = resolveRuleBindings(
        graph,
        rule,
        inputs,
        fact.emittedAt,
        'preview',
      );
      if (bindings)
        fields[name] = traceReceiptDerivation(graph, rule, bindings, anchored);
      continue;
    }
    const source = graph.attribute(fact.entityRef, name)?.source;
    if (source?.kind !== 'reference') continue;
    const parent = nearestSourceFact(
      source.entityRef,
      fact.parentRefs,
      (id) => parents.get(id),
      (prior) => prior.parentRefs,
    );
    const anchor = parent && sourceOf(parent);
    if (
      anchor &&
      equalJsonData(anchor.values[source.attribute], fact.values[name])
    )
      fields[name] = {
        kind: 'reference',
        source: {
          ref: anchor.stepRef,
          entityRef: source.entityRef,
          attribute: source.attribute,
        },
      };
  }
  return fields;
}

/** Keep one ledger per rehearsal. Only explicit plan dependencies can name an earlier output. */
export function collectStoryReceipts(
  graph: DomainGraph,
  plan: StoryExecutionPlan,
  rows: ReadonlyMap<string, StoryExecutionRow>,
  readiness?: FlowReadinessInput,
): {
  onStep: NonNullable<StoryRehearsalOptions['onStep']>;
  project(run: StoryRehearsal): Map<string, StoryScene>;
} {
  const outputs = new Map<string, Output>();
  const fixtures: FlowFixtureTrace[] = [];
  const issues = new Map<string, Omit<FlowStepTrace, 'sequence'>>();
  const missing = new Map<string, number>();
  const onStep: NonNullable<StoryRehearsalOptions['onStep']> = (
    { scene, step },
    result,
    { issue, runtime, effects },
  ) => {
    const ref = canonicalStepRef(scene.id, step.id);
    const row = rows.get(ref);
    if (!row) return;
    const source = issue?.step;
    if (
      !row.output ||
      !result ||
      !('id' in result) ||
      result.type !== row.entityRef
    )
      return;
    if (step.operation === 'read') {
      const prior = row.targetRef && outputs.get(row.targetRef);
      if (prior && prior.instanceId === result.id) outputs.set(ref, prior);
      return;
    }
    const entity = graph.getEntity(row.entityRef);
    if (!entity) return;
    const parents: Output[] = [];
    const output = {
      stepRef: ref,
      instanceId: result.id,
      entityRef: result.type,
      values: result.data ?? {},
      parents,
    };
    if (step.operation !== 'issue') {
      if (entity.category !== 'participant') return;
      const parent = row.parentRef && outputs.get(row.parentRef);
      if (parent) parents.push(parent);
      outputs.set(ref, output);
      fixtures.push({
        ref,
        storyId: row.storyId,
        fixtureId: row.stepId,
        origin: 'local',
        entityId: entity.id,
        entityLabel: entity.label,
        values: output.values,
        dependsOn: parents.map((prior) => prior.stepRef),
      });
      return;
    }
    const fact = effects.dispatch?.ok
      ? effects.dispatch.instance
      : runtime.get(result.id);
    if (!fact?.emittedAt || entity.category !== 'evidence') return;
    const dependencies = new Set<Output>();
    for (const dependency of row.dependencies) {
      const prior = outputs.get(dependency);
      if (prior) dependencies.add(prior);
    }
    const byId = Map.groupBy(dependencies, (prior) => prior.instanceId);
    for (const id of fact.parentRefs) {
      const candidates = byId.get(id);
      if (candidates?.length === 1) parents.push(candidates[0]!);
    }
    if (parents.length < fact.parentRefs.length)
      missing.set(ref, fact.parentRefs.length - parents.length);
    outputs.set(ref, output);
    const input = {
      entityId: entity.id,
      entityKind: entity.kind,
      actorRef: step.actorRef,
      targetActorRef: step.targetActorRef ?? source?.targetActorRef,
      activity: step.activity,
      asOf: fact.emittedAt,
      basedOn: parents.map((prior) => prior.stepRef),
      values: fact.values,
    };
    const needsFields = graph
      .attributesOf(entity.id)
      .some(
        (field) =>
          field.source?.kind === 'reference' ||
          graph.derivationRule(entity.id, field.name),
      );
    issues.set(ref, {
      ...input,
      storyId: row.storyId,
      stepId: row.stepId,
      ref,
      origin: source?.origin ?? 'local',
      prerequisiteAlias: source?.prerequisiteAlias,
      instanceLabel: source?.instanceLabel,
      actorInstanceName: source?.actorInstanceName,
      recipientInstanceName: source?.recipientInstanceName,
      contextRef: entity.contextRef,
      entityLabel: entity.label,
      responsibleRoleRef: entity.responsibleRoleRef,
      narration: source?.narration ?? step.narration,
      gaps: [],
      stepHash: computeStepHash(input),
      ...(needsFields && {
        receiptFields: observedFields(
          graph,
          output,
          fact,
          runtime.ancestors(result.id),
        ),
      }),
    });
  };
  function project(run: StoryRehearsal) {
    const scenes = new Map<string, StoryScene>();
    if (!issues.size) return scenes;
    const statuses = new Map(
      readiness?.steps.map((s) => [s.stepKey, s.status]),
    );
    const steps: FlowStepTrace[] = [];
    for (const [index, result] of run.results.entries()) {
      const ref = canonicalStepRef(result.sceneId, result.stepId);
      const observed = issues.get(ref);
      if (observed) {
        // The compiled HTTP step is qualified; an uncompiled frontier is
        // local to this one readiness report, just like rehearsal results.
        const status = plan.composite
          ? (statuses.get(rows.get(ref)!.instanceId) ?? statuses.get(ref))
          : statuses.get(ref);
        steps.push({
          ...observed,
          sequence: index + 1,
          provenance: result.provenance,
          acceptanceStatus: status,
        });
      }
    }
    const projection = projectStoryFacts(
      {
        flowId: plan.storyId,
        flowTitle: plan.title,
        kind: plan.source.kind ?? 'primary',
        involvedContextRefs: [],
        involvedRoleRefs: [],
        fixtures,
        steps,
        traceDigest: digestOf(
          steps.map(({ ref, stepHash }) => [ref, stepHash]),
        ),
      },
      graph.document,
      true,
      (step, ref) => step.basedOn.includes(ref),
    );
    for (const scene of projection.scenes) {
      const ref = scene.stepRef!;
      const unavailable = missing.get(ref);
      scenes.set(ref, {
        ...scene,
        localStepIndex: scene.stepIndex,
        prerequisites: scene.prerequisites.map((prior) => ({
          ...prior,
          previousLocalIndex: prior.previousStepIndex,
        })),
        ...(unavailable && {
          documentCard: {
            ...scene.documentCard,
            unavailableSourceCount: unavailable,
          },
        }),
      });
    }
    return scenes;
  }
  return { onStep, project };
}
