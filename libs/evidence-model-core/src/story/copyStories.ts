import type { Story } from '@evidence/schema';

export function copyStories(stories: readonly Story[]): Story[] {
  return JSON.parse(JSON.stringify(stories)) as Story[];
}
