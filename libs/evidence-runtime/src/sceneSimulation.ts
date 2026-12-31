import {
  rehearsePlan,
  type DeliverySource,
  type DispatchCommand,
  type DomainFactSeed,
  type FulfillmentRuntime,
  type StoryRehearsalOptions,
  type WhatIfTraceInput,
} from '@evidence/fulfillment';
import type { StoryExecutionPlan } from '@evidence/model-core';
import type { DomainModelDocument, StorySet } from '@evidence/schema';
import { buildDelivery } from '@evidence/api';
import {
  simulationReadPolicy,
  storyReplayPolicy,
} from '@evidence/delivery-pipeline';
import {
  readWorkspaceConfig,
  resolveWorkspaceConfig,
} from '@evidence/model-io';

export function simulationOptions(
  root: string | undefined,
  model: DomainModelDocument,
  plan: StoryExecutionPlan,
): StoryRehearsalOptions {
  const policy = storyReplayPolicy(() => {
    const { delivery } = resolveWorkspaceConfig(
      root ? readWorkspaceConfig(root) : {},
    );
    return buildDelivery(model, delivery, () => false);
  });
  return {
    storyId: plan.storyId,
    authorizeEntitlement: root ? simulationReadPolicy(root) : undefined,
    ...policy(plan),
  };
}

interface RecordedInputs {
  resources: ReadonlyMap<string, DomainFactSeed>;
  delivery?: DeliverySource;
}

/** Capture only the resources bound at this issuance, including their current
 * delivery write. A later command may refresh the same aggregate again. */
function recordedInputs(
  command: DispatchCommand,
  runtime: FulfillmentRuntime,
  source: DeliverySource,
  model: DomainModelDocument,
): RecordedInputs | undefined {
  const resources = new Map<string, DomainFactSeed>();
  function collect(id: string) {
    if (resources.has(id)) return;
    const fact = runtime.get(id);
    if (!fact || fact.emittedAt !== undefined) return;
    for (const parent of fact.parentRefs) collect(parent);
    resources.set(id, fact);
  }
  for (const id of command.parentInstanceIds) collect(id);
  if (!resources.size) return;
  const entity = model.entities.find(({ id }) => id === command.entityRef);
  if (entity?.category !== 'evidence' || !entity.delivery) return { resources };
  const { resourceRef, resultUse } = entity.delivery;
  const id = command.uses?.[resultUse];
  let cursor = id && resources.get(id);
  if (!cursor) return { resources };
  const address = [cursor.instanceId];
  while (cursor.parentRefs.length === 1) {
    cursor = resources.get(cursor.parentRefs[0]!)!;
    address.unshift(cursor.instanceId);
  }
  const write = source.deliveryWrite(resourceRef, address);
  return {
    resources,
    delivery: {
      deliveryWrite: (type, path) =>
        type === resourceRef &&
        path.length === address.length &&
        path.every((part, i) => part === address[i])
          ? write
          : undefined,
    },
  };
}

/** A bound request can depend on live resources, captures and earlier calls.
 * Fork immediately before its actual dispatch, not from a detached template. */
export function sceneSimulation(
  document: DomainModelDocument,
  set: StorySet,
  plan: StoryExecutionPlan,
  options: StoryRehearsalOptions,
  ref: string,
) {
  const observed = new Map<string, Readonly<Record<string, unknown>>>();
  const instances = new Map<string, string>();
  const commands = new Map<
    string,
    { command: DispatchCommand; inputs?: RecordedInputs }
  >();
  let prefix: FulfillmentRuntime | undefined;
  let delivery: DeliverySource | undefined;
  function record(through: string) {
    let afterRequest = false;
    return rehearsePlan(
      document,
      {
        ...options,
        through,
        beforeIssue({ scene, step }, command, runtime, source) {
          const key = `${scene.id}#${step.id}`;
          if (key === ref && through === ref) {
            prefix = runtime.fork();
            delivery = source;
          }
          if (afterRequest || key === ref) {
            commands.set(key, {
              command,
              inputs: afterRequest
                ? recordedInputs(command, runtime, source, document)
                : undefined,
            });
            afterRequest = true;
          }
        },
        onStep({ scene, step }, result) {
          if (step.operation !== 'issue' || !result || !('id' in result))
            return;
          const key = `${scene.id}#${step.id}`;
          instances.set(key, result.id);
          if (result.data) observed.set(key, result.data);
        },
      },
      set,
      plan,
    );
  }
  const baseline = record(ref);
  const issued = baseline.passed && instances.has(ref);
  const scene: WhatIfTraceInput['scene'] =
    issued && prefix
      ? {
          ref,
          fork(through) {
            // Only a recorded downstream trial needs future command inputs. Its
            // receipts are never imported into the request's causal snapshot.
            if (through && !instances.has(through) && !record(through).passed)
              throw Error('STEP_NOT_FOUND');
            const runtime = prefix!.fork();
            return {
              runtime,
              instances,
              dispatch(step, overrides) {
                const recorded = commands.get(step.ref);
                const id = instances.get(step.ref);
                if (
                  !recorded ||
                  !id ||
                  recorded.command.entityRef !== step.entityId
                )
                  throw Error('STEP_NOT_FOUND');
                const { command, inputs } = recorded;
                if (inputs)
                  for (const fact of inputs.resources.values())
                    runtime.seedDomainFact(fact, { refresh: true });
                if (command.asOf) runtime.advanceClock(command.asOf);
                return runtime.dispatch(
                  {
                    ...command,
                    injectedInstanceId: id,
                    callerInputs: overrides
                      ? { ...command.callerInputs, ...overrides }
                      : command.callerInputs,
                  },
                  inputs?.delivery ?? delivery,
                );
              },
            };
          },
        }
      : undefined;
  return { observed, issued, scene };
}
