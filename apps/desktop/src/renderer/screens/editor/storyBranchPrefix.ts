import type { StoryExecutionRow } from '@evidence/model-core';
import {
  expectedStoryRejectionStatus,
  isEvidenceCreation,
  isStoryNavigationRead,
  storyOperation,
} from '@evidence/model-core';
import { type OperationStep, type StoryContent } from '@evidence/schema';

export function availableOutputs(rows: readonly StoryExecutionRow[]) {
  type Instance = { parent?: Instance; deleted?: boolean };
  const instances = new Map<string, Instance>();
  for (const row of rows) {
    const { step, targetRef, parentRef, output } = row;
    const target = targetRef ? instances.get(targetRef) : undefined;
    if (step.operation === 'delete' && target) {
      if (!expectedStoryRejectionStatus(step)) target.deleted = true;
    } else if (output?.cardinality === 'one') {
      const alias = target && !isStoryNavigationRead(step);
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

type References = Partial<
  Pick<
    StoryExecutionRow,
    | 'targetRef'
    | 'parentRef'
    | 'entitlementRef'
    | 'basedOn'
    | 'uses'
    | 'pathParameters'
  >
>;

export function bindOperation(
  step: OperationStep,
  resolve: (ref: string) => string,
): OperationStep {
  return bindReferences({ ...step }, step, resolve);
}

function bindReferences(
  copy: OperationStep,
  refs: References,
  resolve: (ref: string) => string,
  basedOn = refs.basedOn,
) {
  if ('targetRef' in copy && refs.targetRef)
    copy.targetRef = resolve(refs.targetRef);
  if ('parentRef' in copy && refs.parentRef)
    copy.parentRef = resolve(refs.parentRef);
  if ('entitlementRef' in copy && refs.entitlementRef)
    copy.entitlementRef = resolve(refs.entitlementRef);
  if (basedOn && (basedOn.length || 'basedOn' in copy))
    Object.assign(copy, { basedOn: basedOn.map(resolve) });
  if ('uses' in copy && copy.uses && refs.uses)
    copy.uses = Object.fromEntries(
      Object.entries(refs.uses).map(([name, ref]) => [name, resolve(ref)]),
    );
  if ('pathParameters' in copy && refs.pathParameters)
    copy.pathParameters = Object.fromEntries(
      Object.entries(refs.pathParameters).map(([name, parameter]) => [
        name,
        { ...parameter, stepRef: resolve(parameter.stepRef) },
      ]),
    );
  return copy;
}

function operationFields(step: StoryExecutionRow['step']) {
  if ('entityRef' in step) {
    const { entityRef: _, ...fields } = step;
    return fields;
  }
  const { evidenceRef: _, ...fields } = step;
  return fields;
}

export function branchPrefix(
  rows: readonly StoryExecutionRow[],
  finalBasis?: string[],
) {
  const steps: StoryContent[] = [];
  const refs = new Map<string, string>();
  const resolve = (key: string) => {
    const ref = refs.get(key);
    if (!ref) throw Error(`前序操作缺少「${key}」的输入，无法接续。`);
    return ref;
  };
  for (const [i, row] of rows.entries()) {
    const id = `prefix-${i + 1}`;
    const basis =
      i === rows.length - 1 && isEvidenceCreation(row.step)
        ? finalBasis
        : undefined;
    const step = {
      ...operationFields(row.step),
      kind: 'operation',
      id,
      objectRef: row.entityRef,
      operation: storyOperation(row.step.operation),
    } as OperationStep;
    steps.push(bindReferences(step, row, resolve, basis));
    refs.set(row.ref, `${id}#${id}`);
  }
  return { steps, refs };
}
