import type { DomainModelDocument, Story } from '@evidence/schema';
import type { StoryExecutionIndex } from '../story/storySources.js';
import type { IssueContext, Path } from './modelIndex.js';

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

/** A flattened call can represent a nested reference or one inline operation. */
function callPath(
  story: Story,
  alias: string,
  sectionId: string,
  field: Path,
  stepId?: string,
): Path {
  const scene = story.scenes.findIndex(({ id }) => id === sectionId);
  const steps = story.scenes[scene]!.steps;
  // A local alias may itself contain dots. A shorter sibling must not steal
  // diagnostics from that step or one of its nested calls.
  let position = -1;
  for (const [i, { id }] of steps.entries()) {
    if (id === alias) {
      position = i;
      break;
    }
    if (
      alias.startsWith(`${id}.`) &&
      id.length > (steps[position]?.id.length ?? 0)
    )
      position = i;
  }
  const base = ['scenes', scene, 'steps', position];
  const step = steps[position]!;
  if (step.kind === 'operation') return stepId ? [...base, ...field] : base;
  if (!stepId) return [...base, ...field];
  if (step.kind === 'reference' && step.overrides) {
    const key = alias.slice(step.id.length + 1);
    const qualified = key ? `${key}.${stepId}` : stepId;
    const patches = step.overrides.steps;
    if (patches?.[qualified] || patches?.[stepId])
      return [
        ...base,
        'overrides',
        'steps',
        patches[qualified] ? qualified : stepId,
        ...field,
      ];
    return [...base, 'overrides'];
  }
  return base;
}

/** Execution partitions use different offsets and field names. Only source paths leave validation. */
export function executionIssueContext(
  model: DomainModelDocument,
  execution: StoryExecutionIndex,
  ctx: IssueContext,
): IssueContext {
  let positions: Map<string, number> | undefined;
  return {
    addIssue(issue) {
      const [group, position, ...fields] = issue.path;
      if (typeof position !== 'number') return ctx.addIssue(issue);
      const record =
        group === 'issueStories' ||
        group === 'readStories' ||
        group === 'businessStories'
          ? execution[group][position]
          : group === 'aggregateStories'
            ? execution.domainStories[position]
            : group === 'domainStories' || group === 'fulfillmentStories'
              ? execution.sources[group][position]
              : undefined;
      if (!record) return ctx.addIssue(issue);
      positions ??= new Map(model.stories.map(({ id }, i) => [id, i]));
      const at = positions.get(record.id);
      const emit = (index: number, path: PropertyKey[]) =>
        ctx.addIssue({
          ...issue,
          path: ['stories', index, ...path],
          params: { ...issue.params, objectId: model.stories[index]!.id },
        });
      const [field, index, ...rest] = fields;
      const step =
        field === 'steps' && typeof index === 'number' && 'steps' in record
          ? record.steps[index]
          : undefined;
      if (
        step &&
        typeof rest[0] === 'string' &&
        Object.hasOwn(stepFields, rest[0])
      )
        rest[0] = stepFields[rest[0]]!;
      if (at === undefined) {
        // Compiler-created leaves are owned by a call site, not by a source file.
        for (const business of execution.businessStories) {
          const call = business.scenes.find(
            (s) => s.kind !== 'narrative' && s.storyRef === record.id,
          );
          if (!call) continue;
          const owner = positions.get(business.id)!;
          return emit(
            owner,
            callPath(
              model.stories[owner]!,
              call.id,
              call.sectionId,
              rest as Path,
              step?.id,
            ),
          );
        }
        return ctx.addIssue({ ...issue, path: ['stories'] });
      }
      const source = model.stories[at]!;
      if (step) {
        const offset = source.scenes[0]!.steps.findIndex(
          ({ id }) => id === step.id,
        );
        return emit(at, ['scenes', 0, 'steps', offset, ...rest]);
      }
      if (
        field === 'scenes' &&
        typeof index === 'number' &&
        'scenes' in record
      ) {
        const call = record.scenes[index]!;
        return emit(
          at,
          callPath(source, call.id, call.sectionId, rest as Path),
        );
      }
      if (field === 'inputs' && typeof index === 'number')
        return emit(at, ['inputs', Object.keys(source.inputs)[index]!]);
      if (field === 'assembly') fields[0] = 'composition';
      if (field === 'primaryContextRef') fields[0] = 'contextRef';
      return emit(at, fields);
    },
  };
}
