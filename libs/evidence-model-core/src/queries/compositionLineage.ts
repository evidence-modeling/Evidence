import {
  type DomainModelDocument,
  type CompositionPlan,
  type EntityAST,
  type CompositionPrerequisiteBinding,
  type CompositionRoleBinding,
  type StoryPrerequisite,
  canonicalStepRef,
  expectedStoryRejectionStatus,
} from '@evidence/schema';
import { issueFacts, type IssueFacts } from '../story/issueFacts.js';
import { compositionBindings } from '../story/storyComposition.js';
import { leafOwner, operationOwners } from '../story/storyOperations.js';
import { isAllowedPlaysRoleEndpoints } from '../validation/validateRelationship.js';
import { storyCastBindingIssue } from './storyCast.js';
import {
  applyStoryRehearsal,
  findRehearsalClockConflict,
  forkClockConflict,
  missingRemedyEvidence,
  storyLineage,
  type OwnedStoryStep,
  type OwnedStoryFixture,
  type StoryCallFrame,
} from './storyLineage.js';
import { isStoryEvidenceSlot } from './storyWorkObject.js';

export class CompositionLineageError extends Error {
  constructor(
    readonly path: (string | number)[],
    message: string,
  ) {
    super(message);
  }
}

const after = (source: OwnedStoryStep, target: OwnedStoryStep) =>
  source.step.asOf !== undefined &&
  target.step.asOf !== undefined &&
  Date.parse(source.step.asOf) > Date.parse(target.step.asOf);

/** Instantiate each call in its own namespace; only its declared return escapes. */
export function resolveCompositionLineage(
  document: DomainModelDocument,
  compositionId: string,
  facts?: ReadonlyMap<string, IssueFacts>,
  entities: ReadonlyMap<string, EntityAST> = new Map(
    document.entities.map((entity) => [entity.id, entity]),
  ),
) {
  const composition = document.stories.find(
    ({ id }) => id === compositionId,
  )?.composition;
  if (!composition)
    throw new CompositionLineageError(
      [],
      `unknown composition '${compositionId}'`,
    );
  const stories = facts ?? issueFacts(document, entities);
  return expandComposition(
    document,
    compositionBindings(composition, stories),
    stories,
    entities,
    true,
  );
}

export function expandComposition(
  document: DomainModelDocument,
  composition: Pick<
    CompositionPlan,
    'rootStoryId' | 'prerequisites' | 'prerequisiteBindings' | 'roleBindings'
  >,
  facts?: ReadonlyMap<string, IssueFacts>,
  entities: ReadonlyMap<string, EntityAST> = new Map(
    document.entities.map((entity) => [entity.id, entity]),
  ),
  requireRemedyEvidence = false,
) {
  const stories = facts ?? issueFacts(document, entities);
  const root = stories.get(composition.rootStoryId);
  if (!root)
    throw new CompositionLineageError(
      ['rootStoryId'],
      `unknown story '${composition.rootStoryId}'`,
    );

  const prerequisites = new Map<
    string,
    { binding: CompositionPrerequisiteBinding; path: (string | number)[] }
  >();
  const usedPrerequisites = new Set<string>();
  for (const [index, binding] of (
    composition.prerequisiteBindings ?? []
  ).entries()) {
    const path = ['prerequisiteBindings', index];
    const ref = canonicalStepRef(composition.rootStoryId, binding.targetRef);
    const [ownerId, key] = ref.split('#');
    const owner = stories.get(ownerId!);
    if (
      !owner?.prerequisites?.some(
        (edge) => (edge.alias ?? edge.storyId) === key,
      )
    )
      throw new CompositionLineageError(
        [...path, 'targetRef'],
        `unknown prerequisite '${ref}'. Only prerequisites can be bound, never forkedFrom`,
      );
    if (prerequisites.has(ref))
      throw new CompositionLineageError(
        [...path, 'targetRef'],
        `duplicate prerequisite binding '${ref}'`,
      );
    if (binding.providerStoryId && !stories.has(binding.providerStoryId))
      throw new CompositionLineageError(
        [...path, 'providerStoryId'],
        `unknown story '${binding.providerStoryId}'`,
      );
    prerequisites.set(ref, { binding, path });
  }
  function resolvePrerequisite(ownerId: string, edge: StoryPrerequisite) {
    const key = edge.alias ?? edge.storyId;
    const ref = canonicalStepRef(ownerId, key);
    const entry = prerequisites.get(ref);
    if (!entry) return edge;
    usedPrerequisites.add(ref);
    const {
      providerStoryId = edge.storyId,
      stepId = edge.stepId,
      instanceOverrides,
    } = entry.binding;
    const provider = stories.get(providerStoryId)!;
    if (stepId && !provider.steps.some((step) => step.id === stepId))
      throw new CompositionLineageError(
        [...entry.path, 'stepId'],
        `unknown story anchor '${providerStoryId}#${stepId}'`,
      );
    for (const [index, { roleRef }] of (
      instanceOverrides?.cast ?? []
    ).entries()) {
      const issue = storyCastBindingIssue(roleRef, provider, entities);
      if (issue)
        throw new CompositionLineageError(
          [...entry.path, 'instanceOverrides', 'cast', index, 'roleRef'],
          issue,
        );
    }
    const error = missingRemedyEvidence(
      stories.get(ownerId)!,
      edge,
      provider,
      entities,
      stepId,
    );
    if (error) throw new CompositionLineageError(entry.path, error);
    return {
      storyId: providerStoryId,
      stepId,
      alias: providerStoryId === edge.storyId ? edge.alias : key,
      instanceOverrides,
    };
  }

  const bindings = new Map<
    string,
    { binding: CompositionRoleBinding; index: number }
  >();
  for (const [index, binding] of (composition.roleBindings ?? []).entries()) {
    const ref = canonicalStepRef(root.id, binding.slotStepRef);
    const [storyId, stepId] = ref.split('#');
    const slot = stories.get(storyId!)?.steps.find(({ id }) => id === stepId);
    const role = entities.get(slot?.workObjectRef ?? '');
    const path = ['roleBindings', index];
    if (
      !slot ||
      !isStoryEvidenceSlot(role) ||
      bindings.has(ref) ||
      expectedStoryRejectionStatus(slot) !== undefined
    )
      throw new CompositionLineageError(
        [...path, 'slotStepRef'],
        `expected a unique evidence role slot at '${ref}'`,
      );
    const provider = stories.get(binding.providerStoryId);
    if (!provider)
      throw new CompositionLineageError(
        [...path, 'providerStoryId'],
        `unknown story '${binding.providerStoryId}'`,
      );
    const returned = provider.steps.find(
      ({ id }) => id === binding.returnStepId,
    );
    const evidence = entities.get(returned?.workObjectRef ?? '');
    if (
      !evidence ||
      !isAllowedPlaysRoleEndpoints(evidence, role) ||
      !document.relationships.some(
        (edge) =>
          edge.kind === 'plays_role' &&
          edge.sourceRef === evidence.id &&
          edge.targetRef === role.id,
      )
    )
      throw new CompositionLineageError(
        [...path, 'returnStepId'],
        `return from '${provider.id}' must play evidence role '${role.id}'`,
      );
    const inputIds = new Set((provider.inputs ?? []).map(({ id }) => id));
    for (const key of Object.keys(binding.inputBindings ?? {}))
      if (!inputIds.has(key))
        throw new CompositionLineageError(
          [...path, 'inputBindings', key],
          `unknown provider input '${key}'`,
        );
    bindings.set(ref, { binding, index });
  }

  let exception = false;
  const steps: OwnedStoryStep[] = [];
  const fixtures: OwnedStoryFixture[] = [];
  type ProvidedFact = { actual: OwnedStoryStep; entityRef: string };
  const seen = new Map<string, ProvidedFact>();
  const namespaces = new Set<string>();
  const used = new Set<string>();
  const active = new Set<string>();
  const lineages = new Map<string, ReturnType<typeof storyLineage>>();

  function expand(
    storyId: string,
    scope: string,
    stack: readonly StoryCallFrame[],
    inputs: ReadonlyMap<string, ProvidedFact>,
    path: (string | number)[],
    timeShiftMs = 0,
    instanceLabel?: string,
    replayInputsChanged = false,
    simulatedCall = false,
  ) {
    if (active.has(storyId))
      throw new CompositionLineageError(
        path,
        `cyclic composition delegation at '${storyId}'`,
      );
    let lineage = lineages.get(storyId);
    if (!lineage) {
      try {
        lineage = storyLineage(
          stories,
          storyId,
          undefined,
          resolvePrerequisite,
          requireRemedyEvidence ? entities : undefined,
        );
      } catch (error) {
        if (error instanceof CompositionLineageError) throw error;
        throw new CompositionLineageError(
          path,
          error instanceof Error ? error.message : String(error),
        );
      }
      lineages.set(storyId, lineage);
    }
    const qualify = (ref: string) => `${scope}${ref}`;
    const redirects = new Map(
      [...inputs].map(([ref, fact]) => [qualify(ref), fact.actual.ref]),
    );
    const owner = <T extends OwnedStoryStep | OwnedStoryFixture>(fact: T) => ({
      ...fact,
      ref: qualify(fact.ref),
      ...(simulatedCall && { provenance: 'simulation' as const }),
      ...(stack.length && {
        origin: 'delegated' as const,
        callStack: stack,
        prerequisiteAlias: fact.prerequisiteAlias ?? scope,
      }),
      resolveRef: (ref: string) => {
        const qualified = qualify(fact.resolveRef(ref));
        return redirects.get(qualified) ?? qualified;
      },
    });
    fixtures.push(...lineage.fixtures.map(owner));
    const ancestors = new Set(active);
    const checkedForks = new Set<string>();
    active.add(storyId);
    for (const original of lineage.steps) {
      let fact = original;
      if (fact.origin === 'local' && (replayInputsChanged || instanceLabel)) {
        try {
          fact = {
            ...fact,
            ...applyStoryRehearsal(
              fact.step,
              timeShiftMs,
              undefined,
              replayInputsChanged,
            ),
            instanceLabel,
          };
        } catch (error) {
          throw new CompositionLineageError(path, String(error));
        }
      }
      const owned = owner(fact);
      if (ancestors.has(fact.storyId))
        throw new CompositionLineageError(
          path,
          `cyclic composition delegation at '${fact.storyId}'`,
        );
      const template = stories.get(fact.storyId)!;
      const canonical = canonicalStepRef(fact.storyId, fact.step.id);
      const instance = fact.ref.slice(0, fact.ref.indexOf('#'));
      // Check before replacing slots, including a branch made entirely of calls.
      if (template.kind === 'breach_branch') exception = true;
      const fork = template.forkedFrom;
      if (fork?.asOf && !checkedForks.has(instance)) {
        checkedForks.add(instance);
        const anchor = seen.get(
          owned.resolveRef(canonicalStepRef(fork.storyId, fork.stepId)),
        );
        if (
          forkClockConflict(fork.asOf, anchor?.actual.step.asOf, fact.step.asOf)
        )
          throw new CompositionLineageError(
            path,
            `forkedFrom.asOf of '${template.id}' must be between the parent anchor and the first branch step after applying the rehearsal clock`,
          );
      }
      for (const input of template.inputs ?? []) {
        if (
          fact.storyId !== storyId ||
          fact.origin !== 'local' ||
          !inputs.has(canonicalStepRef(storyId, input.id))
        )
          throw new CompositionLineageError(
            path,
            `unbound input '${fact.storyId}#${input.id}'`,
          );
        const provided = inputs.get(
          canonicalStepRef(storyId, input.id),
        )!.actual;
        if (
          after(provided, fact) &&
          [
            ...fact.step.basedOn,
            ...Object.values(fact.step.pathParameters ?? {}).map(
              ({ stepRef }) => stepRef,
            ),
          ].some(
            (ref) =>
              fact.resolveRef(ref) === canonicalStepRef(storyId, input.id),
          )
        )
          throw new CompositionLineageError(
            path,
            `input '${input.id}' is later than '${canonical}'`,
          );
      }
      const entityRef = fact.step.workObjectRef;
      const entry = bindings.get(canonical);
      if (!isStoryEvidenceSlot(entities.get(entityRef))) {
        steps.push(owned);
        if (expectedStoryRejectionStatus(fact.step) === undefined)
          seen.set(owned.ref, { actual: owned, entityRef });
        continue;
      }
      if (!entry)
        throw new CompositionLineageError(
          path,
          `unbound evidence role slot '${canonical}'`,
        );
      used.add(canonical);
      const { binding, index } = entry;
      const bindingPath = ['roleBindings', index];
      const provider = stories.get(binding.providerStoryId)!;
      const inputFacts = new Map<string, ProvidedFact>();
      for (const input of provider.inputs ?? []) {
        const from = binding.inputBindings?.[input.id];
        const local = from?.startsWith('input.')
          ? template.inputs?.find(
              ({ sourceId, id }) => (sourceId ?? id) === from.slice(6),
            )
          : undefined;
        const resolved = from && fact.resolveRef(local?.id ?? from);
        const source = resolved
          ? (inputs.get(resolved) ?? seen.get(qualify(resolved)))
          : undefined;
        if (
          !source ||
          source.entityRef !== input.entityRef ||
          after(source.actual, fact)
        )
          throw new CompositionLineageError(
            [...bindingPath, 'inputBindings', input.id],
            `input '${input.id}' needs a preceding '${input.entityRef}' at or before '${canonical}'`,
          );
        inputFacts.set(canonicalStepRef(provider.id, input.id), source);
      }
      const namespace = `${scope}${instance}/@${binding.alias ?? fact.step.id}/`;
      if (namespaces.has(namespace))
        throw new CompositionLineageError(
          [...bindingPath, 'alias'],
          `duplicate composition call namespace '${namespace}'`,
        );
      namespaces.add(namespace);
      active.add(fact.storyId);
      expand(
        provider.id,
        namespace,
        [
          ...stack,
          {
            parentStoryId: fact.storyId,
            slotStepId: fact.step.id,
            roleEntityRef: entityRef,
          },
        ],
        inputFacts,
        bindingPath,
        fact.rehearsal?.timeShiftMs,
        fact.instanceLabel,
        fact.rehearsal !== undefined,
        owned.provenance === 'simulation' ||
          fact.step.provenance === 'simulation' ||
          provider.provenance === 'simulation',
      );
      if (fact.storyId !== storyId) active.delete(fact.storyId);
      const returned = seen.get(
        `${namespace}${canonicalStepRef(provider.id, binding.returnStepId)}`,
      )?.actual;
      if (!returned || after(returned, fact))
        throw new CompositionLineageError(
          [...bindingPath, 'returnStepId'],
          `return must be available at or before '${canonical}'`,
        );
      redirects.set(owned.ref, returned.ref);
      seen.set(owned.ref, { actual: returned, entityRef });
    }
    active.delete(storyId);
  }

  expand(root.id, '', [], new Map(), ['rootStoryId']);
  for (const [ref, { path }] of prerequisites)
    if (!usedPrerequisites.has(ref))
      throw new CompositionLineageError(
        [...path, 'targetRef'],
        `unreachable prerequisite '${ref}'`,
      );
  const clockConflict = findRehearsalClockConflict(steps);
  if (clockConflict)
    throw new CompositionLineageError(['rootStoryId'], clockConflict);
  for (const [ref, { index }] of bindings)
    if (!used.has(ref))
      throw new CompositionLineageError(
        ['roleBindings', index, 'slotStepRef'],
        `unreachable slot '${ref}'`,
      );
  const ownerOf = composition.prerequisites?.length
    ? operationOwners(
        document.stories,
        document.entities,
        document.relationships,
        entities,
      )
    : undefined;
  const domainPrerequisites = composition.prerequisites?.map((id, i) => {
    const story = document.stories.find((story) => story.id === id);
    if (
      !story ||
      !leafOwner(story, ownerOf!)?.rootEntityRef ||
      (story.origin !== undefined &&
        story.scenes[0]!.steps.every(
          (step) =>
            step.kind === 'operation' && step.operation.action === 'read',
        ))
    )
      throw new CompositionLineageError(
        ['prerequisites', i],
        `invalid resource prerequisite '${id}'`,
      );
    return story;
  });
  return {
    steps,
    fixtures,
    ...(domainPrerequisites?.length && { domainPrerequisites }),
    ...(exception ? { exception: true as const } : {}),
  };
}
