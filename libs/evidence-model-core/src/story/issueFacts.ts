import {
  tryResolveOperationSemantics,
  type DomainModelDocument,
  type EntityAST,
  type OperationStep,
  type Story,
  type StoryInputSlot,
  type StoryProvenance,
  type StoryStepAST,
} from '@evidence/schema';
import { compileInputs, requiresStepPositions } from './storySourceQueries.js';

/** Only the facts used to replay a dependency or delegate an evidence slot. */
export interface IssueFacts {
  readonly id: string;
  readonly title: string;
  readonly kind: NonNullable<Story['kind']>;
  readonly primaryContextRef: string;
  readonly inputs?: StoryInputSlot[];
  readonly steps: StoryStepAST[];
  readonly fixtures?: Story['fixtures'];
  readonly prerequisites?: Story['prerequisites'];
  readonly forkedFrom?: Story['forkedFrom'];
  readonly cast?: Story['cast'];
  readonly provenance?: StoryProvenance;
}

type CreateStep = Extract<OperationStep, { operation: { action: 'create' } }>;
function isIssuance(
  step: OperationStep,
  target: EntityAST,
): step is CreateStep {
  return tryResolveOperationSemantics(target, step.operation) === 'issue';
}

type IssueFields = Omit<
  CreateStep,
  | 'kind'
  | 'operation'
  | 'objectRef'
  | 'contextRef'
  | 'rootEntityRef'
  | 'parentRef'
  | 'actorSlot'
>;

interface IssueInputs {
  readonly inputs?: StoryInputSlot[];
  readonly inputIds?: ReadonlyMap<string, string>;
}

/** A local output, query or seed can have the same authored name as an input. */
export function issueInputs(
  source: Story['inputs'],
  steps: readonly { id: string }[],
  fixtures: Story['fixtures'],
): IssueInputs {
  const inputs = compileInputs(source);
  if (!inputs) return { inputs, inputIds: undefined };
  const inputIds = new Map<string, string>();
  const localIds = new Set(steps.map(({ id }) => id));
  for (const fixture of fixtures ?? []) localIds.add(fixture.id);
  const reserved = new Set(localIds);
  for (const input of inputs) reserved.add(input.id);
  for (const input of inputs) {
    const name = input.id;
    if (localIds.has(name)) {
      let id = `source-input.${name}`;
      for (let suffix = 2; reserved.has(id); suffix++)
        id = `source-input.${name}-${suffix}`;
      reserved.add(id);
      input.id = id;
      input.sourceId = name;
    }
    inputIds.set(name, input.id);
  }
  return { inputs, inputIds };
}

export function mapPathRefs(
  parameters: StoryStepAST['pathParameters'],
  mapRef: (ref: string) => string,
): StoryStepAST['pathParameters'] {
  if (!parameters) return undefined;
  return Object.fromEntries(
    Object.entries(parameters).map(([name, binding]) => [
      name,
      { ...binding, stepRef: mapRef(binding.stepRef) },
    ]),
  );
}

export function issueStep(
  { basedOn, values, sequence, pathParameters, ...fields }: IssueFields,
  workObjectRef: string,
  position: number,
  storePosition: boolean,
  inputIds: ReadonlyMap<string, string> | undefined,
): StoryStepAST {
  const mapRef = (ref: string) =>
    ref.startsWith('input.') ? (inputIds?.get(ref.slice(6)) ?? ref) : ref;
  const sourceDefaults: NonNullable<StoryStepAST['sourceDefaults']> = [];
  if (basedOn === undefined) sourceDefaults.push('basedOn');
  if (values === undefined) sourceDefaults.push('values');
  if (sequence === undefined) sourceDefaults.push('sequence');
  return {
    ...fields,
    workObjectRef,
    basedOn: basedOn?.map(mapRef) ?? [],
    values: values ?? {},
    sequence: sequence ?? position,
    ...(sourceDefaults.length > 0 && { sourceDefaults }),
    ...(storePosition && { sourcePosition: position }),
    ...(pathParameters && {
      pathParameters: mapPathRefs(pathParameters, mapRef),
    }),
  };
}

/** Index authored operations, never generated leaves. An unrelated unfinished
 * call or unknown target must not prevent replay of a valid root. */
export function issueFacts(
  model: DomainModelDocument,
  entities: ReadonlyMap<string, EntityAST> = new Map(
    model.entities.map((entity) => [entity.id, entity]),
  ),
): ReadonlyMap<string, IssueFacts> {
  const facts = new Map<string, IssueFacts>();
  for (const story of model.stories) {
    const content =
      story.scenes.length === 1
        ? story.scenes[0]!.steps
        : story.scenes.flatMap((scene) => scene.steps);
    const steps: StoryStepAST[] = [];
    let slots: IssueInputs | undefined;
    let context: string | undefined;
    for (const [index, step] of content.entries()) {
      if (step.kind !== 'operation') continue;
      const target = entities.get(step.objectRef);
      if (!target || !('contextRef' in target) || !isIssuance(step, target))
        continue;
      context ??= step.contextRef ?? story.contextRef ?? target.contextRef;
      slots ??= issueInputs(story.inputs, content, story.fixtures);
      const {
        objectRef,
        kind: _kind,
        operation: _operation,
        contextRef: _context,
        rootEntityRef: _root,
        actorSlot: _actorSlot,
        parentRef: _parent,
        ...fields
      } = step;
      steps.push(
        issueStep(
          fields,
          objectRef,
          index + 1,
          index !== steps.length,
          slots.inputIds,
        ),
      );
    }
    if (!slots || !context) continue;
    if (steps.length !== content.length || requiresStepPositions(steps))
      for (const [index, step] of steps.entries())
        step.sourcePosition ??= index + 1;
    facts.set(story.id, {
      id: story.id,
      title: story.title,
      primaryContextRef: context,
      kind: story.kind ?? 'primary',
      inputs: slots.inputs,
      steps,
      fixtures: story.fixtures,
      prerequisites: story.prerequisites,
      forkedFrom: story.forkedFrom,
      cast: story.cast,
      ...(story.provenance === 'simulation' && {
        provenance: story.provenance,
      }),
    });
  }
  return facts;
}
