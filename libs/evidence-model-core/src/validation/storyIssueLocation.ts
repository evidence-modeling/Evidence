import type { DomainModelDocument, Story } from '@evidence/schema';
import type { Path } from './modelIndex.js';

/** Resolve validation array offsets against the snapshot that produced them. */
export function storyIssueLocation(model: DomainModelDocument, path: string) {
  const match =
    /^stories\[(\d+)\](?:\.scenes\[(\d+)\]\.steps\[(\d+)\]|\.fixtures\[(\d+)\])?(?:\.(.*))?$/u.exec(
      path,
    );
  if (!match) return undefined;
  const story = model.stories[Number(match[1])];
  if (!story) return undefined;
  return {
    story,
    stepId: story.scenes?.[Number(match[2])]?.steps?.[Number(match[3])]?.id,
    fixtureId: story.fixtures?.[Number(match[4])]?.id,
    field: match[5] ?? '',
  };
}

const stepFields: Record<string, string> = {
  workObjectRef: 'objectRef',
  entityRef: 'objectRef',
  evidenceRef: 'objectRef',
  targetEntityRef: 'objectRef',
  actingRoleRef: 'actorRef',
  parentStepRef: 'parentRef',
  targetStepRef: 'targetRef',
};

/** Step IDs are unique across the original scenes, including after prose. */
export function storyStepPath(source: Story, id: string): Path | undefined {
  for (const [i, scene] of source.scenes.entries()) {
    const j = scene.steps.findIndex((step) => step.id === id);
    if (j >= 0) return ['scenes', i, 'steps', j];
  }
  return undefined;
}

/** Algorithm-local offsets and field names never leave validation. */
export function programPath(
  model: DomainModelDocument,
  program: {
    id: string;
    steps: readonly { id: string }[];
    inputs?: readonly { id: string; sourceId?: string }[];
  },
  path: Path,
): Path {
  const index = model.stories.findIndex(({ id }) => id === program.id);
  const source = model.stories[index]!;
  const [field, position, ...rest] = path;
  const at = ['stories', index];
  if (field === 'steps' && typeof position === 'number') {
    const step = program.steps[position];
    if (!step) return at;
    const location = storyStepPath(source, step.id);
    if (!location) return at;
    if (typeof rest[0] === 'string' && Object.hasOwn(stepFields, rest[0]))
      rest[0] = stepFields[rest[0]]!;
    if (rest[0] === 'sourceStepRef' && 'readKind' in step)
      rest[0] = String(step.readKind).endsWith('_collection')
        ? 'parentRef'
        : 'targetRef';
    return [...at, ...location, ...rest];
  }
  if (field === 'inputs' && typeof position === 'number') {
    const input = program.inputs?.[position];
    return input ? [...at, 'inputs', input.sourceId ?? input.id] : at;
  }
  if (field === 'primaryContextRef') return [...at, 'contextRef'];
  return [...at, ...path];
}
