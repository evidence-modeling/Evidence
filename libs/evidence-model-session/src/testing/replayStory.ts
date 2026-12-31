import type { Story } from '@evidence/schema';

/** A generated replay of a payment fixture with no input slots. */
export function replayStory(root: Story, id = 'replay'): Story {
  return {
    type: 'story',
    id,
    title: `重演${root.title}`,
    provenance: 'simulation',
    inputs: {},
    composition: {
      rootStoryRef: root.id,
      roleBindings: [],
      prerequisiteBindings: [],
    },
    scenes: [
      {
        id: 'root',
        title: root.title,
        steps: [
          { kind: 'reference', id: 'root', storyRef: root.id, bindings: {} },
        ],
      },
    ],
  };
}
