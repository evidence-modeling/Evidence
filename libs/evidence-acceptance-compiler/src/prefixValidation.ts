import type { BoundStoryStep } from '@evidence/api/delivery';
import {
  participantAccessRefs,
  storyIssueLocation,
  type DomainGraph,
  type ValidationResult,
} from '@evidence/model-core';

type PrefixCheck = (
  step: BoundStoryStep,
  causalEntities: readonly string[],
  flowId: string,
) => Readonly<ValidationResult['issues']>;

/** Match diagnostics to the evidence, inputs, actors and rules used by one receipt. */
export function prefixValidation(
  graph: DomainGraph,
  issues: Readonly<ValidationResult['issues']>,
): PrefixCheck {
  const model = graph.document;
  return (
    step: BoundStoryStep,
    causalEntities: readonly string[],
    flowId: string,
  ) => {
    if (!issues.length) return [];
    const refs = new Set([...causalEntities, step.source.actorRef]);
    if (step.source.targetActorRef) refs.add(step.source.targetActorRef);
    const dependencyRefs = new Set(refs);
    for (const id of refs) {
      for (const rule of graph.rulesAffecting(id)) {
        dependencyRefs.add(rule.id);
        for (const binding of Object.values(rule.bindings)) {
          if ('ref' in binding) dependencyRefs.add(binding.ref);
        }
      }
    }
    for (const id of dependencyRefs) {
      const entity = graph.getEntity(id);
      if (!entity) continue;
      if ('contextRef' in entity) dependencyRefs.add(entity.contextRef);
      if (entity.category === 'context') {
        for (const root of entity.rootRefs ?? []) dependencyRefs.add(root);
      }
      if (entity.category === 'participant')
        for (const ref of participantAccessRefs(entity))
          dependencyRefs.add(ref);
      if (entity.category === 'evidence' && entity.delivery) {
        dependencyRefs.add(entity.delivery.requestRef);
        dependencyRefs.add(entity.delivery.resourceRef);
        for (const ref of entity.delivery.invariantRefs ?? [])
          dependencyRefs.add(ref);
      }
      if (entity.category === 'evidence') {
        if (entity.responsibleRoleRef)
          dependencyRefs.add(entity.responsibleRoleRef);
        for (const role of [
          ...(entity.roleRefs ?? []),
          ...(entity.callbackRoleRefs ?? []),
        ])
          dependencyRefs.add(role);
      }
      for (const field of entity.attributes ?? []) {
        if (field.source?.kind === 'reference')
          dependencyRefs.add(field.source.entityRef);
        if (field.source?.kind === 'capability-output')
          dependencyRefs.add(field.source.roleRef);
        if (field.derivedByRuleRef) dependencyRefs.add(field.derivedByRuleRef);
      }
      for (const edge of graph.outgoing(id)) {
        if (
          edge.kind !== 'references' ||
          (edge.flowKind ?? 'primary') !== 'primary'
        )
          continue;
        dependencyRefs.add(edge.id);
        dependencyRefs.add(edge.targetRef);
      }
    }
    return issues.filter(({ path, objectId, code }) => {
      const location = storyIssueLocation(model, path);
      if (location) {
        // Readiness reports resolved sample values separately, with field-level gaps.
        if (
          (code === 'story.value' ||
            code === 'story.input.required' ||
            code === 'story.observation.required') &&
          location.stepId &&
          location.field.startsWith('values.')
        )
          return false;
        return (
          location.story.id === step.storyId &&
          (location.stepId === undefined || location.stepId === step.stepId)
        );
      }
      return (
        objectId === undefined ||
        objectId === flowId ||
        dependencyRefs.has(objectId)
      );
    });
  };
}
