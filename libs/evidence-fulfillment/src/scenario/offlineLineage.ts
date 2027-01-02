import {
  StoryProgramError,
  type StoryExecutionPlan,
  type PlannedLineage,
} from '@evidence/model-core';
import {
  StoryExecutionGap,
  type OfflineStoryOptions,
  type RehearsalSeed,
} from './offlineStorySession.js';

export type OfflineLineage = PlannedLineage;

export function materializeOfflineStory(
  plan: StoryExecutionPlan,
  options: OfflineStoryOptions & { through?: string },
): ReturnType<StoryExecutionPlan['program']> & {
  options: OfflineStoryOptions & { inputs: Record<string, RehearsalSeed> };
  simulatedSeeds: Set<string>;
} {
  try {
    const program = plan.program(options.through);
    return {
      ...program,
      options: { ...options, inputs: { ...options.inputs, ...program.inputs } },
      simulatedSeeds: new Set(program.simulatedSeeds),
    };
  } catch (error) {
    if (!(error instanceof StoryProgramError)) throw error;
    throw new StoryExecutionGap(error.code, error.message);
  }
}
