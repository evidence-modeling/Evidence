export class StorySourceProjectionError extends Error {
  constructor(
    message: string,
    readonly ownerId: string,
    readonly path: (string | number)[],
  ) {
    super(message);
    this.name = 'StorySourceProjectionError';
  }
}
