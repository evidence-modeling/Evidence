import type { CommandOrigin } from '@evidence/model-core/change-plan';

/** Retain the origin of each final object and step, including delayed work. */
export class CommandLocations {
  readonly positions = new Map<string, CommandOrigin>();
  private readonly stepPositions = new Map<
    string,
    (CommandOrigin | undefined)[]
  >();
  constructor(public at: CommandOrigin) {}
  locateStory(
    story: { id: string; steps: { id: string }[] },
    origin: CommandOrigin,
    steps?: Record<string, CommandOrigin>,
  ) {
    this.positions.set(story.id, origin);
    if (!steps) this.stepPositions.delete(story.id);
    else
      this.stepPositions.set(
        story.id,
        story.steps.map(({ id }) =>
          Object.hasOwn(steps, id) ? steps[id] : undefined,
        ),
      );
  }

  readonly record = (id: string) => {
    this.positions.set(id, this.at);
  };

  origin(objectId: string | undefined, path: string) {
    if (!objectId) return this.at;
    const step = /\.steps(?:\.|\[)(\d+)/u.exec(path)?.[1];
    const authored =
      step === undefined
        ? undefined
        : this.stepPositions.get(objectId)?.[Number(step)];
    return authored ?? this.positions.get(objectId) ?? this.at;
  }
}
