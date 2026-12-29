import type {
  DomainStoryAST,
  FulfillmentStory,
  ReadStoryAST,
  ReadStoryStep,
  StoryStepAST,
} from '@evidence/schema';
import {
  compileInputs,
  compileQuery,
  orderSteps,
  projectInputs,
  projectQuery,
  requiresStepPositions,
} from './storySourceQueries.js';

type IssueStep = Extract<
  FulfillmentStory['steps'][number],
  { operation: 'issue' }
>;

function mapPathRefs(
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

function compileIssue(
  step: IssueStep,
  position: number,
  storePosition: boolean,
  inputIds: ReadonlyMap<string, string>,
): StoryStepAST {
  const {
    operation: _operation,
    evidenceRef,
    basedOn,
    values,
    sequence,
    pathParameters,
    ...fields
  } = step;
  const mapRef = (ref: string) =>
    ref.startsWith('input.') ? (inputIds.get(ref.slice(6)) ?? ref) : ref;
  const sourceDefaults: NonNullable<StoryStepAST['sourceDefaults']> = [];
  if (basedOn === undefined) sourceDefaults.push('basedOn');
  if (values === undefined) sourceDefaults.push('values');
  if (sequence === undefined) sourceDefaults.push('sequence');
  return {
    ...fields,
    workObjectRef: evidenceRef,
    basedOn: basedOn?.map(mapRef) ?? [],
    values: values ?? {},
    sequence: sequence ?? position,
    ...(sourceDefaults.length > 0 && { sourceDefaults }),
    ...(storePosition && { sourcePosition: position }),
    pathParameters: mapPathRefs(pathParameters, mapRef),
  };
}

export function compileFulfillmentStory(
  story: FulfillmentStory,
  sourceOrder: number | undefined,
) {
  const {
    id,
    title,
    inputs,
    contextRef,
    origin,
    kind,
    type: _type,
    steps,
    ...metadata
  } = story;
  const issued: StoryStepAST[] = [];
  const queries: ReadStoryStep[] = [];
  const executionInputs = compileInputs(inputs);
  const inputIds = new Map<string, string>();
  const startsWithIssue = steps[0]?.operation === 'issue';
  const mixed = steps.some(
    ({ operation }) => (operation === 'issue') !== startsWithIssue,
  );
  if (executionInputs && (startsWithIssue || mixed)) {
    const localIds = new Set(
      [...steps, ...(metadata.fixtures ?? [])].map(({ id }) => id),
    );
    const reservedIds = new Set([
      ...localIds,
      ...executionInputs.map(({ id }) => id),
    ]);
    for (const input of executionInputs) {
      const name = input.id;
      if (localIds.has(name)) {
        let id = `source-input.${name}`;
        for (let suffix = 2; reservedIds.has(id); suffix++)
          id = `source-input.${name}-${suffix}`;
        reservedIds.add(id);
        input.id = id;
        input.sourceId = name;
      }
      inputIds.set(name, input.id);
    }
  }
  const storePosition = mixed || requiresStepPositions(steps);
  for (const [index, step] of steps.entries()) {
    if (step.operation === 'issue')
      issued.push(compileIssue(step, index + 1, storePosition, inputIds));
    else queries.push(compileQuery(step, index + 1, storePosition));
  }
  const header = { id, title, primaryContextRef: contextRef };
  const owner: DomainStoryAST | undefined = issued.length
    ? {
        ...header,
        ...metadata,
        type: 'story',
        kind: kind ?? 'primary',
        ...(kind === undefined && { implicitKind: true }),
        origin,
        sourceOrder,
        inputs: executionInputs,
        steps: issued,
      }
    : undefined;
  const read: ReadStoryAST | undefined = queries.length
    ? {
        ...header,
        ...(owner
          ? { fulfillmentStoryRef: id }
          : {
              ...metadata,
              kind,
              sourceOrder,
              inputs: executionInputs,
              ...(origin === undefined && { implicitOrigin: true }),
            }),
        type: 'read_story',
        origin: owner ? 'authored' : (origin ?? 'authored'),
        steps: queries,
      }
    : undefined;
  return { owner, read };
}

function projectIssue(
  step: StoryStepAST,
  position: number,
  inputNames: ReadonlyMap<string, string>,
): IssueStep {
  const {
    sourcePosition: _sourcePosition,
    sourceDefaults,
    sequence,
    workObjectRef,
    basedOn,
    values,
    pathParameters,
    ...fields
  } = step;
  const mapRef = (ref: string) => inputNames.get(ref) ?? ref;
  return {
    ...fields,
    operation: 'issue',
    evidenceRef: workObjectRef,
    basedOn:
      basedOn.length || !sourceDefaults?.includes('basedOn')
        ? basedOn.map(mapRef)
        : undefined,
    values:
      Object.keys(values).length || !sourceDefaults?.includes('values')
        ? values
        : undefined,
    sequence:
      sourceDefaults?.includes('sequence') && sequence === position
        ? undefined
        : sequence,
    pathParameters: mapPathRefs(pathParameters, mapRef),
  };
}

export function projectFulfillmentStory(
  owner: DomainStoryAST,
  queries?: ReadStoryAST,
): FulfillmentStory {
  const {
    type: _type,
    primaryContextRef,
    inputs,
    kind,
    implicitKind,
    sourceOrder: _sourceOrder,
    steps,
    ...metadata
  } = owner;
  const inputNames = new Map(
    inputs?.map(({ id, sourceId }) => [id, `input.${sourceId ?? id}`]),
  );
  const ordered = orderSteps<StoryStepAST | ReadStoryStep>(
    queries ? [...steps, ...queries.steps] : steps,
  );
  const projected = ordered.map((step, index) =>
    'workObjectRef' in step
      ? projectIssue(step, index + 1, inputNames)
      : { ...projectQuery(step, index + 1), evidenceRef: step.targetEntityRef },
  );
  return {
    ...metadata,
    type: 'fulfillment_story',
    contextRef: primaryContextRef,
    inputs: projectInputs(inputs),
    kind: kind !== 'primary' || !implicitKind ? kind : undefined,
    steps: projected,
  };
}

export function projectStandaloneFulfillmentQuery(
  read: ReadStoryAST,
): FulfillmentStory {
  const {
    type: _type,
    primaryContextRef,
    inputs,
    origin,
    implicitOrigin,
    sourceOrder: _sourceOrder,
    steps,
    rootEntityRef: _root,
    fulfillmentStoryRef: _owner,
    ...metadata
  } = read;
  return {
    ...metadata,
    type: 'fulfillment_story',
    contextRef: primaryContextRef,
    inputs: projectInputs(inputs),
    origin: implicitOrigin && origin === 'authored' ? undefined : origin,
    steps: orderSteps(steps).map((step, index) => ({
      ...projectQuery(step, index + 1),
      evidenceRef: step.targetEntityRef,
    })),
  };
}
