import {
  buildForkTreeGroups,
  createDomainGraph,
  selectStoryPlans,
  type StoryExecutionPlan,
  type StoryExecutionRow,
  storyStepRole,
  storyReferenceIssues,
  type StoryReferenceIssue,
  type DomainGraph,
  type FlowSegmentRole,
  type ResolvedStoryFixture,
  type ResolvedStoryStep,
  isStoryEvidenceSlot,
  type StoryCallFrame,
  type StoryFactOrigin,
} from '@evidence/model-core';
import { indexStoryRoutes, selectStepRoute } from '@evidence/fulfillment';
import {
  isPartyRole,
  tryResolveOperationSemantics,
  type DomainModelDocument,
  type StoryForkAnchor,
  type StoryKind,
  type StoryPrerequisite,
} from '@evidence/schema';
import { allowedCallerRoleRefs } from './addressing.js';
import type { DeliveryRoute } from './routes.js';

export interface BoundStoryStep {
  sequence: number;
  stepId: string;
  /** The author of this step, including when another story inherits it. */
  storyId: string;
  ref: string;
  /** HTTP identity when the acceptance flow qualifies the plan-local ref. */
  occurrenceId?: string;
  activity: string;
  actorRef: string;
  actorLabel: string;
  workObjectRef: string;
  workObjectLabel: string;
  origin: StoryFactOrigin;
  prerequisiteAlias?: string;
  callStack?: readonly StoryCallFrame[];
  slot?: true;
  role: FlowSegmentRole;
  expectedStatus: number;
  route: DeliveryRoute | null;
  bindingError?: string;
  referenceIssues?: readonly StoryReferenceIssue[];
  /** A unique command route whose authored references could not be bound. */
  candidateRoute?: DeliveryRoute;
  /** Canonical dependencies and authored HTTP facts used by the acceptance compiler. */
  source: ResolvedStoryStep;
}

export interface BoundStoryFlow {
  storyId: string;
  title: string;
  kind: StoryKind;
  primaryContextRef: string;
  rootStoryId: string;
  template?: true;
  inputEntities?: ReadonlyMap<string, string>;
  composed?: true;
  exception?: true;
  depth: number;
  crossContextFromParent: boolean;
  prerequisiteRefs: readonly StoryPrerequisite[];
  forkedFrom?: StoryForkAnchor;
  forkSequence?: number;
  fixtures: readonly ResolvedStoryFixture[];
  steps: readonly BoundStoryStep[];
}

function bindStep(
  graph: DomainGraph,
  step: ResolvedStoryStep,
  candidates: readonly DeliveryRoute[],
  preceding: ReadonlyMap<string, string>,
  precedingParents: ReadonlyMap<string, readonly string[]>,
): Pick<
  BoundStoryStep,
  'route' | 'bindingError' | 'referenceIssues' | 'candidateRoute'
> {
  const matches = selectStepRoute(
    step,
    candidates,
    preceding,
    (ref) => precedingParents.get(ref) ?? [],
  );
  const candidateRoute =
    matches.length === 1
      ? matches[0]
      : candidates.length === 1
        ? candidates[0]
        : undefined;
  const referenceIssues = storyReferenceIssues(step, preceding, candidateRoute);
  if (referenceIssues.length)
    return {
      route: null,
      bindingError: referenceIssues[0]!.message,
      candidateRoute,
      referenceIssues,
    };
  if (
    matches.length === 0 &&
    candidates.length === 0 &&
    graph.getEntity(step.workObjectRef)?.kind === 'other_evidence'
  )
    return {
      route: null,
      bindingError:
        'other_evidence has no command route unless modeled as a terminal escalation hand-off; use fulfillment_confirmation for an independently issued result, or reference the supporting evidence without a story step',
    };
  if (matches.length !== 1)
    return {
      route: null,
      bindingError: candidates.some((route) => route.breachBranch)
        ? 'requires one breach branch identified by the breached request example'
        : 'requires exactly one modeled command route',
    };
  const route = matches[0]!;
  const allowed = allowedCallerRoleRefs(route);
  if (!allowed.includes(step.actorRef)) {
    const actor = graph.getEntity(step.actorRef);
    const role = actor
      ? `'${actor.key}' (${actor.label})`
      : `'${step.actorRef}'`;
    return {
      route: null,
      candidateRoute: route,
      bindingError:
        isPartyRole(actor) && graph.partiesOfRole(actor.id).length === 0
          ? `role ${role} has no playing Party for ${route.id}; bind a domain party via playedBy / plays_role`
          : `role ${role} cannot call ${route.id}; allowed callers: [${allowed.map((ref) => graph.getEntity(ref)?.key ?? ref).join(', ')}]`,
    };
  }
  return { route };
}

function resolvedIssue(
  row: StoryExecutionRow,
  sequence: number,
): ResolvedStoryStep {
  const { step, issue } = row;
  if ('workObjectRef' in step) return step;
  if (step.operation !== 'issue') throw new Error(`Not an issue: ${row.ref}`);
  // The lineage owns authored samples. Only the plan knows this call's endpoints.
  return {
    ...(issue ?? step),
    storyId: row.storyId,
    id: row.stepId,
    ref: row.ref,
    sequence: issue?.sequence ?? step.sequence ?? sequence,
    workObjectRef: row.entityRef,
    origin: issue?.origin ?? 'local',
    values: issue?.values ?? step.values ?? {},
    basedOn: [...row.basedOn],
    pathParameters: row.pathParameters,
    uses: row.uses,
  };
}

export function createStoryFlowBinder(
  model: DomainModelDocument,
  routes: readonly DeliveryRoute[],
) {
  const graph = createDomainGraph(model);
  const { commands } = indexStoryRoutes(model, routes);
  const stories = new Map(model.stories.map((story) => [story.id, story]));
  const slotIds = new Set(
    model.entities.filter(isStoryEvidenceSlot).map(({ id }) => id),
  );
  return (
    plan: StoryExecutionPlan,
    review = false,
  ): BoundStoryFlow | undefined => {
    const { source, rows } = plan;
    const rootId = source.composition?.rootStoryRef ?? source.id;
    const root = stories.get(rootId);
    const kind = root?.kind ?? 'primary';
    const problem = plan.diagnostics[0];
    if (problem && !review) return;
    const draftLineage = problem && plan.graph;
    const fixtures =
      plan.graph?.fixtures ?? (problem ? [] : plan.program().fixtures);
    const inputs = new Map<string, string>();
    for (const [name, type] of Object.entries(source.inputs))
      inputs.set('input.' + name, type);
    const preceding = new Map(inputs);
    const precedingParents = new Map<string, readonly string[]>();
    for (const fixture of fixtures) {
      preceding.set(fixture.ref, fixture.workObjectRef);
      precedingParents.set(fixture.ref, fixture.dependsOn);
    }
    const steps: BoundStoryStep[] = [];
    function bindIssue(issue: ResolvedStoryStep, occurrenceId?: string) {
      const {
        sequence,
        id,
        storyId,
        ref,
        activity,
        actorRef,
        workObjectRef,
        origin,
        prerequisiteAlias,
      } = issue;
      if (graph.isAutomaticExpiryRecord(workObjectRef)) return;
      const slot = slotIds.has(workObjectRef);
      const binding =
        problem && !draftLineage
          ? { route: null, bindingError: problem.message }
          : slot
            ? { route: null }
            : bindStep(
                graph,
                issue,
                commands.get(workObjectRef) ?? [],
                preceding,
                precedingParents,
              );
      preceding.set(ref, workObjectRef);
      precedingParents.set(ref, [
        ...issue.basedOn,
        ...Object.values(issue.pathParameters ?? {}).map(
          ({ stepRef }) => stepRef,
        ),
      ]);
      steps.push({
        sequence,
        stepId: id,
        storyId,
        ref,
        ...(occurrenceId && { occurrenceId }),
        activity,
        actorRef,
        actorLabel: graph.getEntity(actorRef)?.label ?? actorRef,
        workObjectRef,
        workObjectLabel: graph.getEntity(workObjectRef)?.label ?? workObjectRef,
        origin,
        prerequisiteAlias,
        ...(issue.callStack && { callStack: issue.callStack }),
        ...(slot && { slot: true }),
        role: storyStepRole(kind, issue),
        expectedStatus:
          binding.route?.responses.find(
            ({ status }) => status >= 200 && status < 300,
          )?.status ?? 200,
        ...binding,
        source: issue,
      });
    }
    if (draftLineage) {
      // A broken dependency leaves the earlier commands reviewable.
      for (const issue of draftLineage.steps) bindIssue(issue);
    } else if (problem) {
      if (source.composition) return;
      // Broken lineage is visible in the editor, never an execution or grant.
      for (const scene of source.scenes) {
        for (const step of scene.steps) {
          if (step.kind !== 'operation' || step.operation.action !== 'create')
            continue;
          const entity = graph.getEntity(step.objectRef);
          if (
            !entity ||
            tryResolveOperationSemantics(entity, step.operation) !== 'issue'
          )
            continue;
          bindIssue({
            ...step,
            storyId: source.id,
            ref: `${source.id}#${step.id}`,
            origin: 'local',
            workObjectRef: step.objectRef,
            sequence: step.sequence ?? steps.length + 1,
            values: 'values' in step ? (step.values ?? {}) : {},
            basedOn: 'basedOn' in step ? (step.basedOn ?? []) : [],
          });
        }
      }
    } else {
      for (const row of rows) {
        if ('workObjectRef' in row.step || row.step.operation === 'issue') {
          bindIssue(
            resolvedIssue(row, steps.length + 1),
            plan.composite && !plan.graph ? row.instanceId : undefined,
          );
        } else if (row.output?.cardinality === 'one') {
          preceding.set(row.ref, row.entityRef);
          precedingParents.set(row.ref, row.dependencies);
        }
      }
    }
    if (!steps.length) return;
    const entity = graph.getEntity(steps[0]!.workObjectRef);
    return {
      storyId: source.id,
      title: source.title,
      ...(source.composition && { composed: true }),
      ...(plan.graph?.exception && { exception: true }),
      ...((inputs.size || steps.some((step) => step.slot)) && {
        template: true,
        inputEntities: inputs,
      }),
      kind,
      primaryContextRef:
        root?.contextRef ??
        (entity && 'contextRef' in entity
          ? entity.contextRef
          : rows[0]!.contextRef!),
      prerequisiteRefs: root?.prerequisites ?? [],
      forkedFrom: root?.forkedFrom,
      rootStoryId: rootId,
      depth: 0,
      crossContextFromParent: false,
      fixtures,
      steps,
    };
  };
}

/** Review keeps draft gaps and canvas fork order; grants use execution roots only. */
export function bindStoryFlowsToRoutes(
  model: DomainModelDocument,
  routes: readonly DeliveryRoute[],
): BoundStoryFlow[] {
  const bind = createStoryFlowBinder(model, routes);
  const flows = new Map<string, BoundStoryFlow>();
  for (const plan of selectStoryPlans(model)) {
    const flow = bind(plan, true);
    if (
      flow &&
      (plan.composite ||
        flow.steps.some((step) => step.storyId === plan.storyId))
    )
      flows.set(plan.storyId, flow);
  }
  const ordinals = new Map<string, number>();
  for (const { storyId, steps } of flows.values()) {
    let position = 0;
    for (const step of steps)
      if (step.origin === 'local' && step.storyId === storyId)
        ordinals.set(`${storyId}#${step.stepId}`, ++position);
  }
  const ordinal = (story: DomainModelDocument['stories'][number]) => {
    const anchor = story.forkedFrom!;
    return ordinals.get(`${anchor.storyId}#${anchor.stepId}`);
  };
  const result: BoundStoryFlow[] = [];
  for (const { root, descendants } of buildForkTreeGroups(model.stories, {
    order: 'breadth-first',
    compareSiblings: (a, b) =>
      (ordinal(a) ?? Infinity) - (ordinal(b) ?? Infinity),
  })) {
    const flow = flows.get(root.id);
    if (flow) result.push(flow);
    for (const { story, depth } of descendants) {
      const branch = flows.get(story.id);
      if (!branch) continue;
      const parent = flows.get(story.forkedFrom!.storyId);
      result.push({
        ...branch,
        rootStoryId: root.id,
        depth,
        forkSequence: ordinal(story),
        crossContextFromParent:
          branch.primaryContextRef !== parent?.primaryContextRef,
      });
    }
  }
  return result;
}

export interface RouteStoryRef {
  storyId: string;
  kind: StoryKind;
  role: FlowSegmentRole;
}

/** A repeated call can have several roles within a single story. */
export function storyRefsByRoute<T extends { role: FlowSegmentRole }>(
  flows: readonly (Pick<BoundStoryFlow, 'storyId' | 'kind'> & {
    steps: readonly T[];
  })[],
  routeIdOf: (step: T) => string | null,
): ReadonlyMap<string, RouteStoryRef[]> {
  const result = new Map<string, RouteStoryRef[]>();
  for (const { storyId, kind, steps } of flows) {
    for (const step of steps) {
      const id = routeIdOf(step);
      if (id === null) continue;
      const refs = result.get(id) ?? [];
      if (
        !refs.some((ref) => ref.storyId === storyId && ref.role === step.role)
      ) {
        refs.push({ storyId, kind, role: step.role });
        result.set(id, refs);
      }
    }
  }
  return result;
}

/** A projected story step is linked by route ID without embedding another route. */
export interface DeliveryStoryStepBinding
  extends Omit<BoundStoryStep, 'route' | 'source'> {
  readonly routeId: string | null;
}

export interface DeliveryStoryFlow
  extends Omit<BoundStoryFlow, 'steps' | 'fixtures' | 'inputEntities'> {
  readonly domainSeedEntityRefs?: readonly string[];
  readonly steps: readonly DeliveryStoryStepBinding[];
}
