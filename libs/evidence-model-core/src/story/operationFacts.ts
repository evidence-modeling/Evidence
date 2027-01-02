import {
  operationLinkScope,
  storyDependencyOutputs,
} from './operationLinks.js';
import { type ResourceProgram } from './programs/resource.js';
import type { EvidenceStory, StoryStepAST } from './programs/evidence.js';
import { type QueryProgram } from './programs/query.js';
import {
  canonicalStepRef,
  type DomainModelDocument,
  type OperationStep,
  type Story,
} from '@evidence/schema';
import type { ResolvedStoryStep } from '../trace/storyResolver.js';
import { isStoryWorkObject } from '../queries/storyWorkObject.js';
import type { Operation } from './executionRow.js';
import { isEvidenceCreation } from './operationSemantics.js';
import { operationCalls, operationIndex } from './operationCalls.js';
import { resolveStep, type Owner } from './storyOperations.js';
import { compileDomainStep } from './resourceOperation.js';
import {
  compileInputs,
  compileQuery,
  isQuery,
  requiresStepPositions,
} from './queryOperation.js';
import { StorySourceProjectionError } from './storySourceProjectionError.js';
import { StoryProgramError } from './storyProgramError.js';

type Operations = Parameters<typeof storyDependencyOutputs>[0];
interface Group extends Owner {
  source: Story;
  steps: Operation[];
  positions: number[];
}

function localOperations(
  model: DomainModelDocument,
  index: ReturnType<typeof operationIndex>,
  resolve: (step: OperationStep, resource: boolean) => Operation,
) {
  const providers = new Map<string, Operations>();
  const compositions = new Set<string>();
  const groups: Group[] = [];
  for (const source of model.stories) {
    if (source.composition) compositions.add(source.id);
    const owner = index.owner(source);
    const local: Group[] = [];
    let position = 0;
    for (const scene of source.scenes) {
      for (const step of scene.steps) {
        position++;
        if (step.kind !== 'operation') continue;
        const target = owner ?? index.ownerOf(source, step);
        let group = local.find(
          (g) =>
            g.contextRef === target.contextRef &&
            g.rootEntityRef === target.rootEntityRef,
        );
        if (!group) {
          group = { source, ...target, steps: [], positions: [] };
          local.push(group);
          groups.push(group);
        }
        group.positions.push(position);
        group.steps.push(resolve(step, !!target.rootEntityRef));
      }
    }
    if (owner) {
      const { id, inputs, fixtures, prerequisites, forkedFrom } = source;
      providers.set(id, {
        id,
        inputs,
        fixtures,
        prerequisites,
        forkedFrom,
        steps: local[0]!.steps,
      });
    }
  }
  return { index, providers, groups, compositions };
}

function metadata(source: Story) {
  const { id, title, description, tags, prerequisites } = source;
  return {
    id,
    title,
    description,
    tags,
    prerequisites,
    ...(source.provenance === 'simulation' && {
      provenance: source.provenance,
    }),
  };
}

function annotations(source: Story) {
  const { cast, fixtures, forkedFrom, notes, assumptionRefs } = source;
  return { cast, fixtures, forkedFrom, notes, assumptionRefs };
}

function snapshot<T>(value: T): T {
  function freeze(item: unknown) {
    if (item && typeof item === 'object') {
      for (const child of Object.values(item)) freeze(child);
      Object.freeze(item);
    }
  }
  const copy: T = JSON.parse(JSON.stringify(value));
  freeze(copy);
  return copy;
}

function lineageInputs(
  source: Story['inputs'],
  steps: readonly { id: string }[],
  fixtures: Story['fixtures'],
) {
  const inputs = compileInputs(source);
  if (!inputs) return { inputs, inputIds: undefined };
  const inputIds = new Map<string, string>();
  const localIds = new Set(steps.map(({ id }) => id));
  for (const fixture of fixtures ?? []) localIds.add(fixture.id);
  const reserved = new Set(localIds);
  for (const input of inputs) reserved.add(input.id);
  for (const input of inputs) {
    const name = input.id;
    if (localIds.has(name)) {
      let id = `source-input.${name}`;
      for (let suffix = 2; reserved.has(id); suffix++)
        id = `source-input.${name}-${suffix}`;
      reserved.add(id);
      input.id = id;
      input.sourceId = name;
    }
    inputIds.set(name, input.id);
  }
  return { inputs, inputIds };
}

export function mapPathRefs(
  parameters: StoryStepAST['pathParameters'],
  mapRef: (ref: string) => string,
): StoryStepAST['pathParameters'] {
  if (!parameters) return undefined;
  return Object.fromEntries(
    Object.entries(parameters).map(([name, binding]) => [
      name,
      { ...binding, stepRef: mapRef(binding.stepRef) },
    ]),
  );
}

type Creation = Extract<
  Operation,
  { operation: 'create'; evidenceRef: string }
>;

function projectEvidence(
  source: Story,
  nodes: ReturnType<typeof operationIndex>['nodes'],
  resolve: (step: OperationStep, resource: boolean) => Operation,
  creations: Map<string, Creation>,
): EvidenceStory | undefined {
  // Lineage follows authored order even when a draft has unresolved owners or calls.
  const content =
    source.scenes.length === 1
      ? source.scenes[0]!.steps
      : source.scenes.flatMap((scene) => scene.steps);
  let slots: ReturnType<typeof lineageInputs> | undefined;
  let contextRef: string | undefined;
  const mapRef = (ref: string) =>
    ref.startsWith('input.')
      ? (slots?.inputIds?.get(ref.slice(6)) ?? ref)
      : ref;
  const projected: StoryStepAST[] = [];
  for (const [i, item] of content.entries()) {
    if (item.kind !== 'operation' || item.operation.action !== 'create')
      continue;
    const target = nodes.get(item.objectRef);
    if (!isStoryWorkObject(target)) continue;
    const step = resolve(item, false);
    if (!isEvidenceCreation(step)) continue;
    creations.set(canonicalStepRef(source.id, step.id), step);
    contextRef ??= item.contextRef ?? source.contextRef ?? target.contextRef;
    slots ??= lineageInputs(source.inputs, content, source.fixtures);
    const {
      evidenceRef,
      operation: _operation,
      group: _group,
      annotation: _annotation,
      basedOn,
      values,
      sequence,
      pathParameters,
      ...fields
    } = step;
    const position = i + 1;
    projected.push({
      ...(position !== projected.length + 1 && { sourcePosition: position }),
      ...fields,
      objectRef: evidenceRef,
      basedOn: basedOn?.map(mapRef) ?? [],
      values: values ?? {},
      sequence: sequence ?? position,
      ...(pathParameters && {
        pathParameters: mapPathRefs(pathParameters, mapRef),
      }),
    });
  }
  if (!slots || !contextRef) return;
  if (projected.length !== content.length || requiresStepPositions(projected))
    for (const [i, step] of projected.entries()) step.sourcePosition ??= i + 1;
  return {
    ...metadata(source),
    ...annotations(source),
    primaryContextRef: contextRef,
    kind: source.kind ?? 'primary',
    origin: source.origin,
    inputs: slots.inputs,
    steps: projected,
  };
}

function operationView(model: DomainModelDocument) {
  const index = operationIndex(model);
  const resolved = new Map<OperationStep, Operation>();
  function resolve(step: OperationStep, resource: boolean) {
    let value = resolved.get(step);
    if (!value) {
      value = resolveStep(index.nodes, step, resource) as Operation;
      resolved.set(step, value);
    }
    return value;
  }
  let local: ReturnType<typeof localOperations> | undefined;
  const operations = () => (local ??= localOperations(model, index, resolve));
  let evidence: EvidenceStory[] | undefined;
  let sources: ReturnType<typeof collectEvidence> | undefined;
  let resources: ResourceProgram[] | undefined;
  let queries: QueryProgram[] | undefined;
  function stories(): EvidenceStory[] {
    if (evidence) return evidence;
    const result: EvidenceStory[] = [];
    const groups = operations().groups;
    const facts = indexEvidence().stories;
    for (const { source, rootEntityRef, contextRef, steps } of groups) {
      if (rootEntityRef) continue;
      const story = facts.get(source.id);
      if (!story) continue;
      const ids = new Set(steps.map((step) => step.id));
      const localSteps = story.steps.filter((step) => ids.has(step.id));
      if (localSteps.length)
        result.push({
          ...story,
          primaryContextRef: contextRef,
          steps: localSteps,
        });
    }
    evidence = snapshot(result);
    return evidence;
  }
  function collectEvidence() {
    const stories = new Map<string, EvidenceStory>();
    const creations = new Map<string, Creation>();
    for (const source of model.stories) {
      const story = projectEvidence(source, index.nodes, resolve, creations);
      if (story) stories.set(source.id, story);
    }
    // Delegation changes the occurrence path, not the defining operation.
    function operationFor(fact: ResolvedStoryStep): Creation {
      const source = creations.get(canonicalStepRef(fact.storyId, fact.id))!;
      return {
        ...source,
        activity: fact.activity,
        narration: fact.narration,
        asOf: fact.asOf,
        sequence: fact.sequence,
        provenance: fact.provenance,
        values: fact.values,
        expect: fact.expect,
        basedOn: fact.basedOn,
        uses: fact.uses,
        pathParameters: fact.pathParameters,
      };
    }
    return { stories, operationFor };
  }
  function indexEvidence() {
    return (sources ??= collectEvidence());
  }
  function aggregates(): ResourceProgram[] {
    const result: ResourceProgram[] = [];
    for (const { source, contextRef, rootEntityRef, steps } of operations()
      .groups) {
      if (!rootEntityRef || (source.origin && steps.every(isQuery))) continue;
      result.push({
        ...metadata(source),
        contextRef,
        rootEntityRef,
        inputs: compileInputs(source.inputs),
        origin: source.origin,
        steps: steps.map((step) => {
          if (!('entityRef' in step))
            throw new Error(`Invalid resource operation: ${step.id}`);
          return compileDomainStep(step);
        }),
      });
    }
    return snapshot(result);
  }
  function reads(): QueryProgram[] {
    const result: QueryProgram[] = [];
    for (const {
      source,
      contextRef,
      rootEntityRef,
      steps,
      positions,
    } of operations().groups) {
      if (rootEntityRef && (!source.origin || !steps.every(isQuery))) continue;
      const mixed = steps.some(isEvidenceCreation);
      const position =
        mixed ||
        positions.at(-1) !== steps.length ||
        requiresStepPositions(steps);
      const queries = steps.flatMap((step, i) =>
        isQuery(step) ? [compileQuery(step, positions[i]!, position)] : [],
      );
      if (!queries.length) continue;
      result.push({
        primaryContextRef: contextRef,
        rootEntityRef,
        ...(mixed
          ? {
              id: source.id,
              title: source.title,
              evidenceStoryRef: source.id,
              origin: 'authored' as const,
            }
          : {
              ...metadata(source),
              ...annotations(source),
              inputs: compileInputs(source.inputs),
              kind: source.kind,
              origin: source.origin ?? 'authored',
            }),
        steps: queries,
      });
    }
    return snapshot(result);
  }
  const dependencies = new Map<
    string,
    ReturnType<typeof storyDependencyOutputs>
  >();
  return {
    operations,
    stories,
    indexEvidence,
    aggregates: () => (resources ??= aggregates()),
    reads: () => (queries ??= reads()),
    dependencies(id: string): ReturnType<typeof storyDependencyOutputs> {
      let result = dependencies.get(id);
      if (!result) {
        const { providers } = operations();
        const source = providers.get(id);
        result = source ? storyDependencyOutputs(source, providers) : new Map();
        dependencies.set(id, result);
      }
      return result;
    },
  };
}

const cache = new WeakMap<
  DomainModelDocument,
  { key?: string; view: ReturnType<typeof operationView> }
>();
function immutable(value: unknown): boolean {
  return (
    !value ||
    typeof value !== 'object' ||
    (Object.isFrozen(value) && Object.values(value).every(immutable))
  );
}
function view(model: DomainModelDocument) {
  const previous = cache.get(model);
  if (previous && previous.key === undefined) return previous.view;
  const data = [model.stories, model.entities, model.relationships];
  const key =
    Object.isFrozen(model) && data.every(immutable)
      ? undefined
      : JSON.stringify(data);
  if (previous && previous.key === key) return previous.view;
  const current = operationView(model);
  cache.set(model, { key, view: current });
  return current;
}

export function evidenceStories(model: DomainModelDocument) {
  return view(model).stories();
}
export function evidenceExecutionSources(model: DomainModelDocument) {
  return view(model).indexEvidence();
}
export function evidenceStoryIndex(
  model: DomainModelDocument,
): ReadonlyMap<string, EvidenceStory> {
  return evidenceExecutionSources(model).stories;
}
export function resourcePrograms(model: DomainModelDocument) {
  return view(model).aggregates();
}
export function queryPrograms(model: DomainModelDocument) {
  return view(model).reads();
}
export function operationDependencies(
  model: DomainModelDocument,
  storyId: string,
): ReturnType<typeof storyDependencyOutputs> {
  return view(model).dependencies(storyId);
}

interface LinkIssue {
  path: (string | number)[];
  message: string;
}
export function authoredStoryLinkIssues(model: DomainModelDocument) {
  const { index, providers, compositions } = view(model).operations();
  const issues: LinkIssue[] = [];
  for (const [i, root] of model.stories.entries()) {
    const at = ['stories', i];
    const check = operationLinkScope(root.inputs, providers, compositions);
    const provider = providers.get(root.id);
    if (provider) {
      check(
        provider,
        root.id,
        Object.fromEntries(
          Object.keys(root.inputs).map((name) => [name, 'input.' + name]),
        ),
        false,
        (path, message) => {
          if (path[0] === 'steps') {
            const id = provider.steps[Number(path[1])]!.id;
            const position = root.scenes[0]!.steps.findIndex(
              (s) => s.id === id,
            );
            path = ['scenes', 0, 'steps', position, ...path.slice(2)];
          }
          issues.push({ path: [...at, ...path], message });
        },
      );
      continue;
    }
    try {
      const { calls } = operationCalls(model, index, root, undefined, 'links');
      for (const call of calls) {
        const scope = call.inline
          ? {
              id: call.source.id,
              inputs: call.source.inputs,
              steps: call.leaf.scenes[0].steps.map(
                (step) =>
                  resolveStep(
                    index.nodes,
                    step,
                    !!call.leaf.rootEntityRef,
                  ) as Operation,
              ),
            }
          : providers.get(call.source.id)!;
        check(
          scope,
          call.reference.id,
          call.bindings,
          call.inline,
          (path, message) => {
            const section = root.scenes.findIndex((s) =>
              s.steps.some((step) => step.id === call.path[0]),
            );
            if (section < 0) {
              issues.push({
                path: [...at, 'composition', 'rootStoryRef'],
                message,
              });
              return;
            }
            const position = root.scenes[section]!.steps.findIndex(
              (step) => step.id === call.path[0],
            );
            const field =
              path[0] === 'bindings'
                ? path
                : call.inline && call.source === root
                  ? path.slice(2)
                  : ['storyRef'];
            issues.push({
              path: [...at, 'scenes', section, 'steps', position, ...field],
              message,
            });
          },
        );
      }
    } catch (error) {
      if (error instanceof StorySourceProjectionError)
        issues.push({ path: error.path, message: error.message });
      else if (error instanceof StoryProgramError)
        issues.push({ path: at, message: error.message });
      else throw error;
    }
  }
  return issues;
}

export function assertAuthoredStoryLinks(model: DomainModelDocument) {
  const issue = authoredStoryLinkIssues(model)[0];
  if (!issue) return;
  const id = model.stories[Number(issue.path[1])]!.id;
  throw new StorySourceProjectionError(issue.message, id, issue.path);
}
