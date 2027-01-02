import { type ResolvedOperationStep } from './operationSemantics.js';
import { type ResourceOperation } from './programs/resource.js';
import { isQuery } from './queryOperation.js';

type AggregateStep = Extract<ResolvedOperationStep, { objectKind: 'resource' }>;

export function compileDomainStep(step: AggregateStep): ResourceOperation {
  const query = isQuery(step);
  const {
    operation,
    objectRef,
    actorRef,
    id,
    actorSlot,
    activity,
    sequence,
    asOf,
    deniedActorRefs,
    expect,
  } = step;
  return {
    id,
    entityRef: objectRef,
    operation,
    actingRoleRef: actorRef,
    actorSlot,
    activity: activity === id ? undefined : activity,
    sequence,
    asOf,
    deniedActorRefs,
    expect,
    ...('parentRef' in step && { parentStepRef: step.parentRef }),
    ...('targetRef' in step && { targetStepRef: step.targetRef }),
    ...('entitlementRef' in step && { entitlementRef: step.entitlementRef }),
    ...('uses' in step && { uses: step.uses }),
    ...(query && {
      scope: step.scope === 'authorized' ? undefined : step.scope,
      queryParams: step.queryParams,
      halRel: step.halRel,
      readKind: step.readKind,
    }),
    values: 'values' in step ? (step.values ?? {}) : {},
  };
}
