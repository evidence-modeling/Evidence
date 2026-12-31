import {
  expectedStoryRejectionStatus,
  type DomainModelDocument,
  type StorySet,
  type StoryStepAST,
} from '@evidence/schema';
import {
  resolveJourney,
  resolveStory,
  type ResolvedStoryLineage,
  type ResolvedStoryStep,
} from '../trace/storyResolver.js';
import { isGeneratedStoryComposition } from './storySourceBusiness.js';
import {
  storyExecutionIndex,
  StorySourceProjectionError,
  type StoryExecutionIndex,
} from './storySources.js';
import type {
  BusinessStoryInstance,
  BusinessStoryStepContext,
} from './businessStoryPlan.js';
import type { PlannedIssue } from './executionProgram.js';

import { digestOf } from '../validation/modelDigest.js';
import {
  materializeStoryProgram,
  StoryProgramError,
} from './executionProgram.js';

type Source = StorySet[keyof StorySet][number];

/** Schedule the materialized program lazily: a prefix must not require later bindings. */
function* storyExecutionSteps(
  source: Source,
  set: StorySet,
): Generator<{
  sceneId: string;
  storyId: string;
  step: BusinessStoryStepContext['step'];
  ref: string;
  bindings: Record<string, string>;
}> {
  if (source.type !== 'business_story') {
    for (const step of source.steps)
      yield {
        sceneId: source.id,
        bindings: {},
        storyId: source.id,
        step,
        ref: `${source.id}#${step.id}`,
      };
    return;
  }
  const systems = new Map<
    string,
    Exclude<Source, { type: 'business_story' }>
  >();
  for (const story of [...set.domainStories, ...set.fulfillmentStories]) {
    if (systems.has(story.id))
      throw new StoryProgramError(
        'ambiguous_story',
        `Duplicate story '${story.id}'`,
      );
    systems.set(story.id, story);
  }
  const outputs = new Map<string, string>();
  for (const [name, type] of Object.entries(source.inputs))
    outputs.set(`input.${name}`, type);
  for (const scene of source.scenes) {
    if (scene.kind === 'narrative') continue;
    const target = systems.get(scene.storyRef);
    if (
      !target ||
      (scene.kind === 'domain') !== (target.type === 'domain_story')
    )
      throw new Error(
        `${source.id}/${scene.id}: unresolved reference '${scene.storyRef}'`,
      );
    for (const [name, type] of Object.entries(target.inputs)) {
      const ref = scene.bindings[name];
      if (!ref || outputs.get(ref) !== type)
        throw new StoryProgramError(
          'unresolved_binding',
          `${source.id}/${scene.id}: '${name}' requires an earlier '${type}' output or input, got '${ref}'`,
        );
    }
    for (const step of target.steps) {
      const ref = `${scene.id}#${step.id}`;
      if (
        step.operation !== 'delete' &&
        step.operation !== 'list' &&
        expectedStoryRejectionStatus(step) === undefined
      )
        outputs.set(
          ref,
          'entityRef' in step ? step.entityRef : step.evidenceRef,
        );
      yield {
        sceneId: scene.id,
        bindings: scene.bindings,
        storyId: target.id,
        step,
        ref,
      };
    }
  }
}
interface Program {
  story: Source;
  set: StorySet;
  inputs: Record<string, BusinessStoryInstance & { parentId?: string }>;
  issues: ReadonlyMap<string, PlannedIssue>;
  templateIds: ReadonlyMap<string, string>;
  simulatedSeeds: ReadonlySet<string>;
  rows: readonly StoryExecutionRow[];
}
type Operation = BusinessStoryStepContext['step'];

/** ref is local to the root; instanceId is unambiguous across roots, never a resource ID. */
export interface StoryExecutionRow {
  rootId: string;
  path: readonly string[];
  sceneId: string;
  storyId: string;
  stepId: string;
  ref: string;
  instanceId: string;
  entityRef: string;
  step: Operation | ResolvedStoryStep;
  issue?: ResolvedStoryStep;
  bindings: Record<string, string>;
  dependencies: readonly string[];
  uses: Readonly<Record<string, string>>;
  basedOn: readonly string[];
  targetRef?: string;
  parentRef?: string;
  entitlementRef?: string;
  output?: { ref: string; type: string; cardinality: 'one' | 'many' };
}

export interface StoryExecutionPlan {
  storyId: string;
  title: string;
  readonly snapshot: { modelId: string; modelDigest: string };
  readonly rows: readonly StoryExecutionRow[];
  readonly diagnostics: readonly { code: string; message: string }[];
  readonly graph: ResolvedStoryLineage | undefined;
  /** Static scene program, optionally restricted to a prefix before expanding later calls. */
  program(source?: Source): Program;
  source: Source;
  /** A helper can run within a call but must not be published as a second scenario. */
  authored: boolean;
  route: 'graph' | 'aggregate' | 'query' | 'scenes';
  narrativeOnly: boolean;
  occurrences: readonly {
    sceneId: string;
    storyRef: string;
    bindings: Record<string, string>;
  }[];
}

/** Translate a presentation occurrence only when the engine runs the expanded graph. */
export function storyExecutionRef(
  plan: StoryExecutionPlan,
  ref: string,
): string {
  if (plan.route !== 'graph' || plan.source.type !== 'business_story')
    return ref;
  const split = ref.indexOf('#');
  if (split < 0) return ref;
  const matches = plan.occurrences.filter(
    (o) => o.sceneId === ref.slice(0, split),
  );
  if (matches.length !== 1) return ref;
  const occurrence = matches[0]!;
  const id = ref.slice(split + 1);
  const owner = occurrence.storyRef;
  const bindings = plan.source.assembly?.roleBindings?.filter(
    ({ slotStepRef }) =>
      slotStepRef === `${owner}#${id}` ||
      (occurrence.sceneId === 'root' && slotStepRef === id),
  );
  if (bindings && bindings.length > 1) return ref;
  const binding = bindings?.[0];
  const resolved = binding
    ? `${owner}/@${binding.alias ?? id}/${binding.providerStoryId}#${binding.returnStepId}`
    : `${owner}#${id}`;
  return plan.rows.some((row) => row.ref === resolved) ? resolved : ref;
}

function executionRow(
  rootId: string,
  sceneId: string,
  storyId: string,
  stepId: string,
  ref: string,
  step: StoryExecutionRow['step'],
  bindings: Record<string, string>,
): StoryExecutionRow {
  const graph = 'workObjectRef' in step;
  const entityRef = graph
    ? step.workObjectRef
    : 'entityRef' in step
      ? step.entityRef
      : step.evidenceRef;
  const resolve = (key: string) => {
    if (graph) return key;
    if (key.startsWith('input.') && !key.includes('#'))
      return bindings[key.slice(6)] ?? key;
    if (key.startsWith(storyId + '#')) key = key.slice(storyId.length + 1);
    return key.includes('#') ? key : sceneId + '#' + key;
  };
  const uses =
    'uses' in step && step.uses
      ? Object.fromEntries(
          Object.entries(step.uses).map(([k, v]) => [k, resolve(v)]),
        )
      : {};
  const basedOn =
    'basedOn' in step && step.basedOn ? step.basedOn.map(resolve) : [];
  const parentRef =
    'parentRef' in step && step.parentRef ? resolve(step.parentRef) : undefined;
  const targetRef =
    'targetRef' in step && step.targetRef ? resolve(step.targetRef) : undefined;
  const entitlementRef =
    'entitlementRef' in step && step.entitlementRef
      ? resolve(step.entitlementRef)
      : undefined;
  const dependencies = new Set([...basedOn, ...Object.values(uses)]);
  if ('pathParameters' in step)
    for (const { stepRef } of Object.values(step.pathParameters ?? {}))
      dependencies.add(resolve(stepRef));
  for (const dep of [parentRef, targetRef, entitlementRef])
    if (dep) dependencies.add(dep);
  return {
    rootId,
    sceneId,
    storyId,
    stepId,
    ref,
    instanceId: rootId + '/' + ref,
    path: graph
      ? ref.slice(0, ref.indexOf('#')).split('/')
      : sceneId.split('.'),
    entityRef,
    step,
    ...(graph && { issue: step }),
    bindings,
    dependencies: [...dependencies],
    uses,
    basedOn,
    ...(targetRef && { targetRef }),
    ...(parentRef && { parentRef }),
    ...(entitlementRef && { entitlementRef }),
    ...((graph || step.operation !== 'delete') &&
      expectedStoryRejectionStatus(step) === undefined && {
        output: {
          ref,
          type: entityRef,
          cardinality: !graph && step.operation === 'list' ? 'many' : 'one',
        },
      }),
  };
}

function schedule(
  plan: StoryExecutionPlan,
  set: StorySet,
): readonly StoryExecutionRow[] {
  const { source, storyId: rootId } = plan;
  if (
    source.type === 'business_story' &&
    source.assembly?.status === 'NEEDS_REBIND'
  )
    throw new StoryProgramError(
      'unavailable_journey',
      '故事需要重新绑定后才能演练。',
    );
  const rows: StoryExecutionRow[] = [];
  if (plan.graph) {
    // Link only direct calls to their presentation aliases. Nested providers
    // keep their complete graph paths, even when they share a template.
    const aliases = new Map(
      plan.occurrences.map((o) => [o.storyRef, o.sceneId]),
    );
    if (source.type === 'business_story') {
      for (const id of source.assembly?.prerequisites ?? []) {
        const domain = set.domainStories.find((s) => s.id === id);
        if (!domain) continue;
        for (const step of domain.steps)
          rows.push(
            executionRow(
              rootId,
              aliases.get(id) ?? id,
              id,
              step.id,
              id + '#' + step.id,
              step,
              {},
            ),
          );
      }
    }
    for (const step of plan.graph.steps) {
      const path = step.ref.slice(0, step.ref.indexOf('#'));
      rows.push(
        executionRow(
          rootId,
          aliases.get(path) ?? path,
          step.storyId,
          step.id,
          step.ref,
          step,
          {},
        ),
      );
    }
  } else return plan.program().rows;
  return uniqueRows(rootId, rows);
}

function sceneProgram(
  model: DomainModelDocument,
  set: StorySet,
  source: Source,
) {
  const program = materializeStoryProgram(model, set, source);
  const rows: StoryExecutionRow[] = [];
  const rootId = source.id;
  const { story, templateIds, issues } = program;
  for (const { sceneId, storyId, step, ref, bindings } of storyExecutionSteps(
    story,
    program.set,
  )) {
    const issue = issues.get(ref)?.step;
    const row = executionRow(
      rootId,
      sceneId,
      issue?.storyId ?? templateIds.get(storyId) ?? storyId,
      issue?.id ?? step.id,
      ref,
      step,
      bindings,
    );
    if (issue) row.issue = issue;
    rows.push(row);
  }
  return { ...program, rows: uniqueRows(rootId, rows) };
}

function uniqueRows(rootId: string, rows: StoryExecutionRow[]) {
  const seen = new Set<string>();
  for (const { ref } of rows) {
    if (seen.has(ref))
      throw new StoryProgramError(
        'ambiguous_step',
        rootId + ': duplicate execution ref ' + ref,
      );
    seen.add(ref);
  }
  return rows;
}

/** Match within one root. A repeated local ID is not a request for the first call. */
export function storyTarget(
  model: DomainModelDocument,
  storyId: string,
  stepId: string,
  sources?: StorySet,
): StoryExecutionRow | undefined {
  let plan: StoryExecutionPlan | undefined;
  try {
    plan = storyExecutionPlan(model, storyId, sources);
  } catch (error) {
    if (!(error instanceof StorySourceProjectionError)) throw error;
    return;
  }
  if (!plan?.authored || plan.diagnostics.length) return;
  let found: StoryExecutionRow | undefined;
  for (const row of plan.rows) {
    if (
      stepId !== row.ref &&
      stepId !== row.stepId &&
      stepId !== row.instanceId &&
      !(
        (plan.source.type === 'business_story'
          ? plan.source.assembly
          : plan.source.prerequisites?.length) &&
        'entityRef' in row.step &&
        stepId === row.storyId + '#' + row.stepId
      )
    )
      continue;
    if (found) return;
    found = row;
  }
  return found;
}
function planner(
  model: DomainModelDocument,
  set: StorySet,
  index: StoryExecutionIndex,
) {
  let snapshot: StoryExecutionPlan['snapshot'] | undefined;
  const ids = new Set<string>();
  const ambiguous = new Set<string>();
  for (const group of [
    set.businessStories,
    set.domainStories,
    set.fulfillmentStories,
  ])
    for (const { id } of group) {
      if (ids.has(id)) ambiguous.add(id);
      ids.add(id);
    }
  const generated = new Set(index.generated);
  const queries = new Set<string>();
  const mixed = new Set<string>();
  for (const { id, fulfillmentStoryRef } of index.readStories) {
    if (fulfillmentStoryRef) mixed.add(fulfillmentStoryRef);
    else queries.add(id);
  }
  const issuers = new Set(index.issueStories.map((s) => s.id));
  const needsMaterialization = (step: StoryStepAST) =>
    !!step.uses || expectedStoryRejectionStatus(step) !== undefined;
  const inspectLineage = index.issueStories.some((s) =>
    s.steps.some(needsMaterialization),
  );
  function route(
    source: Source,
    lineage: () => ResolvedStoryLineage,
  ): StoryExecutionPlan['route'] {
    if (Object.keys(source.inputs).length) return 'scenes';
    if (source.type === 'business_story') {
      const assembly = source.assembly;
      if (
        !assembly ||
        !isGeneratedStoryComposition(model, source) ||
        mixed.has(assembly.rootStoryRef) ||
        index.domainStories.some(
          (s) =>
            assembly.prerequisites?.includes(s.id) &&
            (s.prerequisites?.length ||
              s.inputs?.length ||
              model.rules.some((rule) =>
                rule.counterexamples?.some(
                  (example) =>
                    example.storyId === source.id &&
                    s.steps.some(
                      ({ id }) =>
                        example.atStepId === id ||
                        example.atStepId.endsWith(`#${id}`),
                    ),
                ),
              ) ||
              s.steps.some((step) => step.entitlementRef || step.uses)),
        )
      )
        return 'scenes';
    } else {
      if (source.steps.some((s) => 'entitlementRef' in s && s.entitlementRef))
        return 'scenes';
      if (queries.has(source.id)) {
        // A scoped trial needs the provider's live aggregate, not just the projected read.
        return source.prerequisites?.length &&
          model.rules.some((rule) =>
            rule.counterexamples?.some(
              (example) => example.storyId === source.id,
            ),
          )
          ? 'scenes'
          : 'query';
      }
      if (source.type === 'domain_story')
        return source.prerequisites?.length ? 'scenes' : 'aggregate';
      if (
        !issuers.has(source.id) ||
        mixed.has(source.id) ||
        source.steps.some(
          (s) =>
            s.operation !== 'issue' ||
            s.uses ||
            expectedStoryRejectionStatus(s) !== undefined,
        )
      )
        return 'scenes';
    }
    if (inspectLineage) {
      try {
        const resolved = lineage();
        if (resolved.steps.some(needsMaterialization)) return 'scenes';
      } catch {
        // Let the materializer report the specific unresolved dependency with its call site.
        return 'scenes';
      }
    }
    return 'graph';
  }
  return (source: Source): StoryExecutionPlan => {
    const occurrences =
      source.type === 'business_story'
        ? source.scenes.flatMap((scene) =>
            scene.kind === 'narrative'
              ? []
              : [
                  {
                    sceneId: scene.id,
                    storyRef: scene.storyRef,
                    bindings: scene.bindings,
                  },
                ],
          )
        : [{ sceneId: source.id, storyRef: source.id, bindings: {} }];
    let resolved: ResolvedStoryLineage | undefined;
    const lineage = () =>
      (resolved ??=
        source.type === 'business_story'
          ? resolveJourney(model, source.id)
          : resolveStory(model, source.id));
    const engine = route(source, lineage);
    let program: Program | undefined;
    let rows: readonly StoryExecutionRow[] | undefined;
    const diagnostics: { code: string; message: string }[] = [];
    function compileRows() {
      if (rows) return rows;
      try {
        if (ambiguous.has(source.id))
          throw new StoryProgramError(
            'ambiguous_story',
            'Duplicate story: ' + source.id,
          );
        return (rows = schedule(plan, set));
      } catch (error) {
        if (
          !(error instanceof Error) ||
          error instanceof TypeError ||
          error instanceof RangeError
        )
          throw error;
        diagnostics.push({
          code:
            error instanceof StoryProgramError
              ? error.code
              : 'unresolved_lineage',
          message: error.message,
        });
        return (rows = []);
      }
    }
    const plan: StoryExecutionPlan = {
      get snapshot() {
        return (snapshot ??= {
          modelId: model.manifest.id,
          modelDigest: digestOf(model),
        });
      },
      get rows() {
        return compileRows();
      },
      get diagnostics() {
        compileRows();
        return diagnostics;
      },
      get graph() {
        return engine === 'graph' ? lineage() : undefined;
      },
      program(selected = source) {
        if (selected !== source) return sceneProgram(model, set, selected);
        return (program ??= sceneProgram(model, set, source));
      },
      storyId: source.id,
      title: source.title,
      source,
      authored: !generated.has(source.id),
      route: engine,
      narrativeOnly:
        source.type === 'business_story' &&
        !source.assembly &&
        !occurrences.length,
      occurrences,
    };
    return plan;
  };
}

export function storyExecutionPlans(
  model: DomainModelDocument,
  set?: StorySet,
): StoryExecutionPlan[] {
  const index = storyExecutionIndex(model);
  set ??= index.sources;
  const compile = planner(model, set, index);
  return [
    ...set.businessStories,
    ...set.domainStories,
    ...set.fulfillmentStories,
  ].map(compile);
}

export function storyExecutionPlan(
  model: DomainModelDocument,
  storyId: string,
  set?: StorySet,
): StoryExecutionPlan | undefined {
  const index = storyExecutionIndex(model);
  set ??= index.sources;
  let source: Source | undefined;
  for (const group of [
    set.businessStories,
    set.domainStories,
    set.fulfillmentStories,
  ])
    for (const story of group)
      if (story.id === storyId) {
        if (source) return;
        source = story;
      }
  return source && planner(model, set, index)(source);
}
