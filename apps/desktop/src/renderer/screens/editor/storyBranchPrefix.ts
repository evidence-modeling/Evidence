import type { StoryExecutionRow } from '@evidence/model-core';
import {
  expectedStoryRejectionStatus,
  isStoryNavigationRead,
  storyOperation,
  type OperationStep,
  type StoryContent,
} from '@evidence/schema';

// Updates and detail reads keep the identity of their target. A successful
// delete invalidates every alias, including outputs below a deleted parent.
export function availableOutputs(rows: readonly StoryExecutionRow[]) {
  type Instance = { parent?: Instance; deleted?: boolean };
  const instances = new Map<string, Instance>();
  for (const row of rows) {
    const { step, targetRef, parentRef, output } = row;
    const target = targetRef ? instances.get(targetRef) : undefined;
    if ('operation' in step && step.operation === 'delete' && target) {
      if (!expectedStoryRejectionStatus(step)) target.deleted = true;
    } else if (output?.cardinality === 'one') {
      const alias =
        target && 'operation' in step && !isStoryNavigationRead(step);
      instances.set(
        row.ref,
        alias
          ? target
          : { parent: parentRef ? instances.get(parentRef) : undefined },
      );
    }
  }
  return rows.filter(({ ref }) => {
    let instance = instances.get(ref);
    if (!instance) return false;
    while (instance) {
      if (instance.deleted) return false;
      instance = instance.parent;
    }
    return true;
  });
}

/** Bind all the ways an operation may consume a previous instance, not just
 * basedOn. Explicit self references must also follow a copied operation. */
export function bindOperation(
  step: OperationStep,
  resolve: (ref: string) => string,
): OperationStep {
  const copy = { ...step };
  if ('targetRef' in copy && copy.targetRef)
    copy.targetRef = resolve(copy.targetRef);
  if ('parentRef' in copy && copy.parentRef)
    copy.parentRef = resolve(copy.parentRef);
  if ('entitlementRef' in copy && copy.entitlementRef)
    copy.entitlementRef = resolve(copy.entitlementRef);
  if ('basedOn' in copy && copy.basedOn)
    copy.basedOn = copy.basedOn.map(resolve);
  if ('uses' in copy && copy.uses)
    copy.uses = Object.fromEntries(
      Object.entries(copy.uses).map(([name, ref]) => [name, resolve(ref)]),
    );
  if ('pathParameters' in copy && copy.pathParameters)
    copy.pathParameters = Object.fromEntries(
      Object.entries(copy.pathParameters).map(([name, parameter]) => [
        name,
        { ...parameter, stepRef: resolve(parameter.stepRef) },
      ]),
    );
  return copy;
}

function operation(row: StoryExecutionRow, id: string): OperationStep {
  const { step, issue, entityRef: objectRef } = row;
  if ('workObjectRef' in step) {
    const {
      actorRef,
      activity,
      targetActorRef,
      narration,
      asOf,
      values,
      expect,
      basedOn,
      pathParameters,
      uses,
      deniedActorRefs,
    } = step;
    return {
      kind: 'operation',
      id,
      objectRef,
      operation: { action: 'create' },
      actorRef,
      activity,
      targetActorRef,
      narration,
      asOf,
      values,
      expect,
      basedOn,
      pathParameters,
      uses,
      deniedActorRefs,
    };
  }
  const { operation, ...fields } = step;
  if ('entityRef' in fields) {
    const { entityRef: _, ...source } = fields;
    return {
      ...source,
      kind: 'operation',
      id,
      objectRef,
      operation: storyOperation(operation),
    } as OperationStep;
  }
  const { evidenceRef: _, ...source } = fields;
  return {
    ...source,
    kind: 'operation',
    id,
    objectRef,
    operation: storyOperation(operation),
    ...(issue && { values: issue.values, narration: issue.narration }),
  } as OperationStep;
}

/** Snapshot the effective prefix only. Calling the full source here would
 * replay its happy-path tail, and a bare local ID would conflate repeated calls. */
export function branchPrefix(
  rows: readonly StoryExecutionRow[],
  finalBasis?: string[],
) {
  const steps: StoryContent[] = [];
  const refs = new Map<string, string>();
  for (const [i, row] of rows.entries()) {
    const id = `prefix-${i + 1}`;
    const step = operation(row, id);
    if (
      i === rows.length - 1 &&
      finalBasis &&
      step.operation.action === 'create' &&
      !('entityRef' in row.step)
    )
      Object.assign(step, { basedOn: finalBasis });
    const resolve = (key: string) => {
      if (key.startsWith('input.') && !key.includes('#'))
        key = row.bindings[key.slice(6)] ?? key;
      else if (
        key.startsWith(`${row.storyId}#`) &&
        !('workObjectRef' in row.step)
      )
        key = `${row.sceneId}${key.slice(row.storyId.length)}`;
      else if (!key.includes('#')) key = `${row.sceneId}#${key}`;
      const ref = refs.get(key);
      if (!ref) throw Error(`前序操作缺少「${key}」的输入，无法接续。`);
      return ref;
    };
    steps.push(bindOperation(step, resolve));
    refs.set(row.ref, `${id}#${id}`);
  }
  return { steps, refs };
}
