import type { Story } from '@evidence/schema';

/** JSON payloads inside steps may be opaque schema values or draft proxies. */
export function copyStories(stories: readonly Story[]): Story[] {
  return JSON.parse(JSON.stringify(stories)) as Story[];
}
