import type {
  DomainModelDocument,
  OperationStep,
  Story,
  StoryContent,
} from '@evidence/schema';

type CreateStep = Extract<OperationStep, { operation: { action: 'create' } }>;

export function isCreate(step: StoryContent): step is CreateStep {
  return step.kind === 'operation' && step.operation.action === 'create';
}

export function sourceCreate(story: Story, id: string) {
  for (const scene of story.scenes) {
    const step = scene.steps.find((item) => item.id === id);
    if (step && isCreate(step)) return step;
  }
  return undefined;
}

/** Counterfactuals edit the authored operation, not its resolved issue or input bindings. */
export function probePrefix(
  document: DomainModelDocument,
  storyId: string,
  through: string,
  stepId: string,
  change: Pick<CreateStep, 'asOf' | 'values'>,
): DomainModelDocument {
  const source = document.stories.find((story) => story.id === storyId);
  const scene = source?.scenes[0];
  if (!source || !scene || source.scenes.length !== 1)
    throw new Error(`Expected an authored operation group: ${storyId}`);
  const last = scene.steps.findIndex((step) => step.id === through);
  const at = scene.steps.findIndex((step) => step.id === stepId);
  const step = scene.steps[at];
  if (!step || at > last || !isCreate(step))
    throw new Error(`Missing issue in prefix: ${storyId}#${stepId}`);
  const steps = scene.steps.slice(0, last + 1);
  steps[at] = { ...step, ...change };
  const edited = { ...source, scenes: [{ ...scene, steps }] };
  return {
    ...document,
    stories: document.stories.map((story) =>
      story === source ? edited : story,
    ),
  };
}
