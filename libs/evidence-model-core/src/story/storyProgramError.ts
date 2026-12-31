export class StoryProgramError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly storyId?: string,
    readonly path?: readonly string[],
  ) {
    super(message);
  }
}
