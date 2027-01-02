import {
  isEvidenceCreation,
  type StoryExecutionPlan,
} from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';
import type {
  DeliverySource,
  DispatchCommand,
  DomainFactSeed,
  FulfillmentRuntime,
} from '../runtime/types.js';
import {
  rehearsePlan,
  type StoryRehearsalOptions,
} from '../scenario/rehearseStory.js';
import type { WhatIfTraceInput } from './whatIfScenario.js';

interface RecordedInputs {
  resources: ReadonlyMap<string, DomainFactSeed>;
  delivery?: DeliverySource;
}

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
    if (!fact || fact.createdAt !== undefined) return;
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

export function sceneSimulation(
  document: DomainModelDocument,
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
        beforeEvidenceCreate({ scene, step }, command, runtime, source) {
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
          if (!isEvidenceCreation(step) || !result || !('id' in result)) return;
          const key = `${scene.id}#${step.id}`;
          instances.set(key, result.id);
          if (result.data) observed.set(key, result.data);
        },
      },
      plan,
    );
  }
  const baseline = record(ref);
  const created = baseline.passed && instances.has(ref);
  const scene: WhatIfTraceInput['scene'] =
    created && prefix
      ? {
          ref,
          fork(through) {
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
                  recorded.command.entityRef !== step.objectRef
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
  return { observed, created, scene };
}
