import { isContractContext, StorySchema, type Story } from '@evidence/schema';
import {
  deriveStoryStepInputs,
  storyStepObservations,
  type DomainGraph,
} from '@evidence/model-core';
import type {
  DispatchCommand,
  DispatchResult,
  DomainFactInstance,
} from './types.js';

export interface DispatchRecord {
  command: DispatchCommand;
  result: DispatchResult;
}

export function storyDraft(
  graph: DomainGraph,
  seeds: readonly DomainFactInstance[],
  history: readonly DispatchRecord[],
  title: string,
): Story {
  let number = 1;
  while (
    graph.document.stories.some((story) => story.id === `session-${number}`)
  )
    number++;
  let contextRef: string | undefined;
  const fixtures: NonNullable<Story['fixtures']> = [];
  const steps: Story['scenes'][number]['steps'] = [];
  const refs = new Map<string, string>();
  for (const [index, seed] of seeds.entries()) {
    const id = `seed-${index + 1}`;
    fixtures.push({
      id,
      objectRef: seed.entityRef,
      dependsOn: seed.parentRefs.map((parent) => refs.get(parent)!),
      values: structuredClone(seed.values),
    });
    refs.set(seed.instanceId, id);
  }
  for (const [index, { command, result }] of history.entries()) {
    const entity = graph.getEntity(command.entityRef);
    if (!result.ok || entity?.category !== 'evidence') continue;
    if (
      !contextRef &&
      entity.contextRef &&
      isContractContext(graph.getEntity(entity.contextRef))
    )
      contextRef = entity.contextRef;
    const id = `fact-${index + 1}`;
    const dependencies = (command.basedOn ?? command.parentInstanceIds)
      .map((parent) => refs.get(parent))
      .filter((ref): ref is string => !!ref);
    const actorRef = command.actingRoleRef;
    const fields = new Set(
      [
        ...deriveStoryStepInputs(
          entity,
          graph.rules(),
          graph.outgoing(entity.id),
          { get: graph.getEntity },
        ),
        ...storyStepObservations(entity, graph.rules(), graph),
      ].map(({ name }) => name),
    );
    if (!actorRef)
      throw new Error(
        'An evidence step needs an acting role to export a story.',
      );
    steps.push({
      kind: 'operation',
      operation: { action: 'create' },
      id,
      objectRef: entity.id,
      asOf: result.instance.createdAt,
      actorRef,
      values: structuredClone(
        Object.fromEntries(
          Object.entries(result.instance.values).filter(([name]) =>
            fields.has(name),
          ),
        ),
      ),
      activity: '提交',
      sequence: steps.length + 1,
      basedOn: dependencies,
      ...(command.uses && {
        uses: Object.fromEntries(
          Object.entries(command.uses).map(([name, id]) => {
            const ref = refs.get(id);
            if (!ref)
              throw new Error(
                `Missing recorded input '${name}' for the story draft.`,
              );
            return [name, ref];
          }),
        ),
      }),
    });
    refs.set(result.instance.instanceId, id);
  }
  if (!contextRef)
    throw new Error('故事需要至少一条合同上下文中的已履约事实。');
  return StorySchema.parse({
    type: 'story',
    id: `session-${number}`,
    title,
    kind: 'primary',
    contextRef,
    inputs: {},
    fixtures,
    scenes: [{ id: 'main', title, steps }],
  });
}
