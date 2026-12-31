import type {
  DomainStory,
  FulfillmentStory,
  ReadStoryStep,
  StoryInputSlot,
} from '@evidence/schema';

type SystemStep =
  | DomainStory['steps'][number]
  | FulfillmentStory['steps'][number];
type QueryStep = Extract<SystemStep, { operation: 'read' | 'list' }>;

export function compileInputs(
  inputs: Record<string, string>,
): StoryInputSlot[] | undefined {
  const entries = Object.entries(inputs);
  return entries.length
    ? entries.map(([id, entityRef]) => ({ id, entityRef }))
    : undefined;
}

export function projectInputs(
  inputs: StoryInputSlot[] | undefined,
): Record<string, string> {
  return Object.fromEntries(
    (inputs ?? []).map(({ id, entityRef, sourceId }) => [
      sourceId ?? id,
      entityRef,
    ]),
  );
}

export function isQuery<T extends SystemStep>(
  step: T,
): step is Extract<T, QueryStep> {
  return step.operation === 'read' || step.operation === 'list';
}

export function compileQuery(
  step: QueryStep,
  position: number,
  storePosition: boolean,
): ReadStoryStep {
  const read = step.operation === 'read';
  const sourceStepRef = read ? step.targetRef : step.parentRef;
  const readKind = read
    ? 'canonical_detail'
    : sourceStepRef
      ? 'contextual_collection'
      : 'top_level_collection';
  const sourceDefaults: NonNullable<ReadStoryStep['sourceDefaults']> = [];
  if (step.readKind === undefined) sourceDefaults.push('readKind');
  if (step.sequence === undefined) sourceDefaults.push('sequence');
  return {
    id: step.id,
    ...(storePosition && { sourcePosition: position }),
    sequence: step.sequence ?? position,
    ...(sourceDefaults.length > 0 && { sourceDefaults }),
    actorRef: step.actorRef,
    ...('actorSlot' in step && { actorSlot: step.actorSlot }),
    activity: step.activity === step.id ? undefined : step.activity,
    targetEntityRef: 'entityRef' in step ? step.entityRef : step.evidenceRef,
    readKind: step.readKind ?? readKind,
    sourceStepRef,
    scope: step.scope === 'authorized' ? undefined : step.scope,
    entitlementRef: step.entitlementRef,
    asOf: step.asOf,
    halRel: step.halRel,
    queryParams: step.queryParams,
    expect: step.expect,
    deniedActorRefs: step.deniedActorRefs,
  };
}

export function projectQuery(step: ReadStoryStep, position: number) {
  const {
    id,
    sourceStepRef,
    actorRef,
    asOf,
    expect,
    deniedActorRefs,
    queryParams,
    halRel,
    readKind,
  } = step;
  const sequence =
    step.sourceDefaults?.includes('sequence') && step.sequence === position
      ? undefined
      : step.sequence;
  const common = {
    id,
    activity: step.activity ?? id,
    actorRef,
    scope: step.scope ?? ('authorized' as const),
    asOf,
    expect,
    deniedActorRefs,
    queryParams,
    halRel,
    sequence,
  };
  switch (readKind) {
    case 'contextual_detail':
    case 'canonical_detail':
    case 'async_poll_result':
      return {
        ...common,
        operation: 'read' as const,
        targetRef: sourceStepRef,
        entitlementRef: step.entitlementRef,
        readKind:
          sourceStepRef !== undefined &&
          readKind === 'canonical_detail' &&
          step.sourceDefaults?.includes('readKind')
            ? undefined
            : readKind,
      };
    case 'top_level_collection':
    case 'contextual_collection':
      return {
        ...common,
        operation: 'list' as const,
        parentRef: sourceStepRef,
        entitlementRef: step.entitlementRef,
        readKind:
          readKind ===
            (sourceStepRef
              ? 'contextual_collection'
              : 'top_level_collection') &&
          step.sourceDefaults?.includes('readKind')
            ? undefined
            : readKind,
      };
  }
}

export function requiresStepPositions(
  steps: readonly { sequence?: number }[],
): boolean {
  let previous = 0;
  for (const [index, step] of steps.entries()) {
    const sequence = step.sequence ?? index + 1;
    if (sequence <= previous) return true;
    previous = sequence;
  }
  return false;
}

export function orderSteps<
  T extends { sequence: number; sourcePosition?: number },
>(steps: readonly T[]): readonly T[] {
  let previous = 0;
  for (const step of steps) {
    const position = step.sourcePosition ?? step.sequence;
    if (position < previous) {
      return steps.toSorted(
        (a, b) =>
          (a.sourcePosition ?? a.sequence) - (b.sourcePosition ?? b.sequence),
      );
    }
    previous = position;
  }
  return steps;
}

export function orderStories<T>(
  entries: { sourceOrder?: number; story: T }[],
): T[] {
  return entries
    .sort((a, b) => (a.sourceOrder ?? Infinity) - (b.sourceOrder ?? Infinity))
    .map(({ story }) => story);
}
