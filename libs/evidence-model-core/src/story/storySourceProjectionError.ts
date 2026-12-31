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

  /** Splitting retains the author's story, scene and step order. Resolve the
   * owning call (not the root expanding it) only on a failed projection. */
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
