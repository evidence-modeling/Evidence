import type { Story, StoryContent } from '@evidence/schema';

export class StorySourceProjectionError extends Error {
  constructor(
    message: string,
    readonly ownerId: string,
    readonly path: (string | number)[],
  ) {
    super(message);
    this.name = 'StorySourceProjectionError';
  }

  static atStep(
    message: string,
    stories: readonly Story[],
    owner: Story,
    step: StoryContent,
    ...field: (string | number)[]
  ) {
    const scene = owner.scenes.findIndex(({ steps }) => steps.includes(step));
    return new StorySourceProjectionError(message, owner.id, [
      'stories',
      stories.indexOf(owner),
      'scenes',
      scene,
      'steps',
      owner.scenes[scene]!.steps.indexOf(step),
      ...field,
    ]);
  }
}
