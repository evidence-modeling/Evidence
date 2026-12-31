import {
  operationLinkScope,
  storyDependencyOutputs,
  type AggregateStory,
  type DomainModelDocument,
  type DomainStoryAST,
  type ReadStoryAST,
  type Story,
} from '@evidence/schema';
import type { Operation } from './executionRow.js';
import { issueFacts } from './issueFacts.js';
import { operationCalls, operationIndex } from './operationCalls.js';
import { resolveStep, type Owner } from './storyOperations.js';
import { compileDomainStep } from './storySourceDomain.js';
import {
  compileInputs,
  compileQuery,
  isQuery,
  requiresStepPositions,
} from './storySourceQueries.js';
import { StorySourceProjectionError } from './storySourceProjectionError.js';
import { StoryProgramError } from './storyProgramError.js';

type Operations = Parameters<typeof storyDependencyOutputs>[0];
interface Group extends Owner {
  source: Story;
  steps: Operation[];
  positions: number[];
}

/** Only local operations are indexed. References, overrides and prerequisite
 * visits belong to a root's plan, not to the declaration of a new story. */
function localOperations(model: DomainModelDocument) {
  const index = operationIndex(model);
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
        group.steps.push(
          resolveStep(index.nodes, step, !!target.rootEntityRef) as Operation,
        );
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
  const { cast, fixtures, forkedFrom, notes, storytelling, assumptionRefs } =
    source;
  return { cast, fixtures, forkedFrom, notes, storytelling, assumptionRefs };
}

/** Cache only detached, immutable facts. In particular, never freeze an Immer
 * draft, a sample owned by the author, or the model's arrays. */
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

function operationView(model: DomainModelDocument) {
  let local: ReturnType<typeof localOperations> | undefined;
  const operations = () => (local ??= localOperations(model));
  let issues: DomainStoryAST[] | undefined;
  let resources: AggregateStory[] | undefined;
  let queries: ReadStoryAST[] | undefined;
  function issuance(): DomainStoryAST[] {
    const facts = issueFacts(model, operations().index.nodes);
    const result: DomainStoryAST[] = [];
    for (const { source, contextRef, rootEntityRef, steps } of operations()
      .groups) {
      if (rootEntityRef) continue;
      const factsForSource = facts.get(source.id);
      if (!factsForSource) continue;
      const ids = new Set(steps.map((step) => step.id));
      const issued = factsForSource.steps.filter((step) => ids.has(step.id));
      if (!issued.length) continue;
      result.push({
        ...metadata(source),
        ...annotations(source),
        type: 'story',
        primaryContextRef: contextRef,
        kind: factsForSource.kind,
        ...(source.kind === undefined && { implicitKind: true }),
        origin: source.origin,
        inputs: factsForSource.inputs,
        steps: issued,
      });
    }
    return snapshot(result);
  }
  function aggregates(): AggregateStory[] {
    const result: AggregateStory[] = [];
    for (const { source, contextRef, rootEntityRef, steps } of operations()
      .groups) {
      if (!rootEntityRef || (source.origin && steps.every(isQuery))) continue;
      result.push({
        ...metadata(source),
        type: 'domain_story',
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
  function reads(): ReadStoryAST[] {
    const result: ReadStoryAST[] = [];
    for (const {
      source,
      contextRef,
      rootEntityRef,
      steps,
      positions,
    } of operations().groups) {
      if (rootEntityRef && (!source.origin || !steps.every(isQuery))) continue;
      const mixed = steps.some((step) => step.operation === 'issue');
      const position =
        mixed ||
        positions.at(-1) !== steps.length ||
        requiresStepPositions(steps);
      const queries = steps.flatMap((step, i) =>
        isQuery(step) ? [compileQuery(step, positions[i]!, position)] : [],
      );
      if (!queries.length) continue;
      result.push({
        type: 'read_story',
        primaryContextRef: contextRef,
        rootEntityRef,
        ...(mixed
          ? {
              id: source.id,
              title: source.title,
              fulfillmentStoryRef: source.id,
              origin: 'authored' as const,
            }
          : {
              ...metadata(source),
              ...annotations(source),
              inputs: compileInputs(source.inputs),
              kind: source.kind,
              origin: source.origin ?? 'authored',
              ...(source.origin === undefined && {
                implicitOrigin: true as const,
              }),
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
    issuance: () => (issues ??= issuance()),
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

export function issuanceFacts(model: DomainModelDocument) {
  return view(model).issuance();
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
        (path, message) =>
          issues.push({
            path:
              path[0] === 'steps'
                ? [...at, 'scenes', 0, ...path]
                : [...at, ...path],
            message,
          }),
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
