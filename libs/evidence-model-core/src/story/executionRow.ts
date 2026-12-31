import {
  expectedStoryRejectionStatus,
  storyOperation,
  type Story,
  type StoryOperation,
} from '@evidence/schema';
import { StoryProgramError } from './storyProgramError.js';
import type { ResolvedStoryStep } from '../trace/storyResolver.js';
import type { BusinessStoryStepContext } from './executeStoryRows.js';
import type { OperationCall } from './operationCalls.js';
export type Operation = BusinessStoryStepContext['step'];

/** ref is local to the root; instanceId is unambiguous across roots, never a resource ID. */
export interface StoryExecutionRow {
  rootId: string;
  path: readonly string[];
  sectionId: string;
  title: string;
  instanceLabel?: string;
  contextRef?: string;
  rootEntityRef?: string;
  provenance?: Story['provenance'];
  action: StoryOperation;
  actorRef: string;
  /** Authored call site. ref is the execution key, which may name a delegated return. */
  alias: string;
  pathParameters?: Record<string, { stepRef: string; jsonpath: string }>;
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

export interface OperationRow extends StoryExecutionRow {
  step: Operation;
}

export function executionRow<T extends Operation | ResolvedStoryStep>(
  rootId: string,
  call: OperationCall,
  step: T,
  bindings: Record<string, string>,
  issue?: ResolvedStoryStep,
  actualRef?: string,
): StoryExecutionRow & { step: T } {
  const sceneId = call.reference.id;
  const storyId = issue?.storyId ?? call.source.id;
  const stepId = issue?.id ?? step.id;
  const alias = sceneId + '#' + step.id;
  const ref = actualRef ?? alias;
  const graph = 'workObjectRef' in step;
  const entityRef = graph
    ? step.workObjectRef
    : 'entityRef' in step
      ? step.entityRef
      : step.evidenceRef;
  const resolve = (key: string) => {
    if (graph || call.inline) return key;
    if (key.startsWith('input.') && !key.includes('#')) {
      const binding = bindings[key.slice(6)];
      if (!binding)
        throw new StoryProgramError(
          'unresolved_binding',
          ref + ': undeclared input ' + key,
          storyId,
          call.path,
        );
      return binding;
    }
    if (key.startsWith(storyId + '#')) key = key.slice(storyId.length + 1);
    if (key.includes('#'))
      throw new StoryProgramError(
        'unresolved_binding',
        ref + ': out-of-scope reference ' + key,
        storyId,
        call.path,
      );
    return ref.slice(0, ref.indexOf('#') + 1) + key;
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
  let pathParameters: StoryExecutionRow['pathParameters'];
  if ('pathParameters' in step && step.pathParameters) {
    pathParameters = Object.fromEntries(
      Object.entries(step.pathParameters).map(
        ([key, { stepRef, jsonpath }]) => {
          const resolved = resolve(stepRef);
          dependencies.add(resolved);
          return [key, { stepRef: resolved, jsonpath }];
        },
      ),
    );
  }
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
      : issue && issue.storyId !== call.source.id
        ? [
            ...call.path,
            ...issue.ref.slice(0, issue.ref.indexOf('#')).split('/'),
          ]
        : call.path,
    alias,
    sectionId: call.sectionId,
    title: call.title,
    ...(call.leaf.title !== call.source.title && {
      instanceLabel: call.leaf.title,
    }),
    contextRef: call.contextRef,
    rootEntityRef: call.leaf.rootEntityRef,
    provenance: call.provenance,
    action: storyOperation(graph ? 'issue' : step.operation),
    actorRef: step.actorRef,
    ...(pathParameters && { pathParameters }),
    entityRef,
    step,
    ...(issue && { issue }),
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
