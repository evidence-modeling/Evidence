import { type ResolvedOperationStep } from './operationSemantics.js';
import { type QueryOperation } from './programs/query.js';
import { type StoryInputSlot } from './programs/fields.js';

type QueryStep = Extract<ResolvedOperationStep, { operation: 'read' | 'list' }>;

export function compileInputs(
  inputs: Record<string, string>,
): StoryInputSlot[] | undefined {
  const entries = Object.entries(inputs);
  return entries.length
    ? entries.map(([id, entityRef]) => ({ id, entityRef }))
    : undefined;
}

export function isQuery<T extends ResolvedOperationStep>(
  step: T,
): step is Extract<T, QueryStep> {
  return step.operation === 'read' || step.operation === 'list';
}

export function compileQuery(
  step: QueryStep,
  position: number,
  storePosition: boolean,
): QueryOperation {
  const read = step.operation === 'read';
  const sourceStepRef = read ? step.targetRef : step.parentRef;
  const readKind = read
    ? 'canonical_detail'
    : sourceStepRef
      ? 'contextual_collection'
      : 'top_level_collection';
  return {
    id: step.id,
    ...(storePosition && { sourcePosition: position }),
    sequence: step.sequence ?? position,
    actorRef: step.actorRef,
    ...('actorSlot' in step && { actorSlot: step.actorSlot }),
    activity: step.activity === step.id ? undefined : step.activity,
    targetEntityRef: 'entityRef' in step ? step.entityRef : step.evidenceRef,
    readKind: step.readKind ?? readKind,
    sourceStepRef,
    scope: step.scope === 'authorized' ? undefined : step.scope,
    entitlementRef: step.entitlementRef,
    asOf: step.asOf,
    halRel: step.halRel,
    queryParams: step.queryParams,
    expect: step.expect,
    deniedActorRefs: step.deniedActorRefs,
  };
}

export function requiresStepPositions(
  steps: readonly { sequence?: number }[],
): boolean {
  let previous = 0;
  for (const [index, step] of steps.entries()) {
    const sequence = step.sequence ?? index + 1;
    if (sequence <= previous) return true;
    previous = sequence;
  }
  return false;
}
