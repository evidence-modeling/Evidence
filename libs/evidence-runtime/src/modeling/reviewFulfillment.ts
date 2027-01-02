import {
  createDomainGraph,
  extractRuleAttributeAccesses,
  type ModelHealthIssue,
} from '@evidence/model-core';
import {
  decisionRequestRef,
  equalJsonData,
  type DomainModelDocument,
  type RuleAST,
} from '@evidence/schema';
import { equalExcept } from './reviewOccurrences.js';

export interface ReviewFulfillmentScope {
  requestId: string;
  exception: NonNullable<ModelHealthIssue['exception']>;
}

/** A gap is not authority to change another request, policy, or historical story. */
export function preservesFulfillmentScope(
  before: DomainModelDocument,
  after: DomainModelDocument,
  { requestId, exception }: ReviewFulfillmentScope,
) {
  if (
    !equalExcept(before, after, {
      entities: true,
      rules: true,
      relationships: true,
      stories: true,
    })
  )
    return false;
  const graph = createDomainGraph(after);
  if (!graph.fulfillmentDefinition(requestId)) return false;
  const originalRules = new Map(before.rules.map((rule) => [rule.id, rule]));
  const original = exception.ruleId
    ? originalRules.get(exception.ruleId)
    : undefined;
  const ruleId = original?.kind === 'breach' ? original.id : undefined;
  const newCondition = (rule: RuleAST) => {
    if (ruleId || originalRules.has(rule.id)) return false;
    if (exception.kind === 'deadline')
      return rule.trigger?.event === 'on_deadline';
    if (exception.kind === 'trigger') return true;
    if (rule.trigger?.event === 'on_deadline') return false;
    const { accesses } = extractRuleAttributeAccesses(rule);
    return exception.fields.every(({ entityRef, attribute }) =>
      accesses.some(
        (field) =>
          field.entityRef === entityRef && field.attribute === attribute,
      ),
    );
  };
  const scopedRules = new Set(
    after.rules
      .filter(
        (rule) =>
          rule.kind === 'breach' &&
          decisionRequestRef(rule) === requestId &&
          (rule.id === ruleId || newCondition(rule)),
      )
      .map(({ id }) => id),
  );
  if (ruleId && !scopedRules.has(ruleId)) return false;
  const requests = new Set([requestId]);
  // New compensation requests may only be reached from this exception.
  for (const edge of after.relationships) {
    if (
      edge.targetRef === requestId &&
      edge.flowKind &&
      edge.flowKind !== 'primary' &&
      edge.breachRuleRef &&
      scopedRules.has(edge.breachRuleRef) &&
      !before.entities.some(({ id }) => id === edge.sourceRef)
    )
      requests.add(edge.sourceRef);
  }
  const ruleAllowed = (rule: RuleAST) =>
    scopedRules.has(rule.id) ||
    (rule.kind === 'completion' &&
      requests.has(decisionRequestRef(rule) ?? '') &&
      decisionRequestRef(rule) !== requestId);
  const originalEdges = new Map(
    before.relationships.map((edge) => [edge.id, edge]),
  );
  const existingBreachOfRequest = (id: string) => {
    const rule = originalRules.get(id);
    return rule?.kind === 'breach' && decisionRequestRef(rule) === requestId;
  };
  const isRemedy = (edge: DomainModelDocument['relationships'][number]) =>
    edge.kind === 'references' &&
    edge.targetRef === requestId &&
    !!edge.flowKind &&
    edge.flowKind !== 'primary';
  if (exception.kind === 'trigger') {
    // Bind an existing unbound remedy without editing its rule or the rest of the edge.
    return (
      equalExcept(before, after, { relationships: true, rules: true }) &&
      equalJsonData(
        before.rules,
        after.rules.filter(({ id }) => !scopedRules.has(id)),
      ) &&
      before.relationships.length === after.relationships.length &&
      before.relationships.every((edge, index) => {
        const next = after.relationships[index]!;
        return (
          equalJsonData(edge, next) ||
          (isRemedy(edge) &&
            !edge.breachRuleRef &&
            !!next.breachRuleRef &&
            (existingBreachOfRequest(next.breachRuleRef) ||
              scopedRules.has(next.breachRuleRef)) &&
            equalExcept(edge, next, { breachRuleRef: true }))
        );
      })
    );
  }
  const newCompensation = (id: string) =>
    id !== requestId && requests.has(id) && !!graph.fulfillmentDefinition(id);
  const edgeAllowed = (edge: DomainModelDocument['relationships'][number]) =>
    (isRemedy(edge) &&
      (!graph.fulfillmentDefinition(edge.sourceRef) ||
        newCompensation(edge.sourceRef)) &&
      (edge.breachRuleRef
        ? scopedRules.has(edge.breachRuleRef) || edge.breachRuleRef === ruleId
        : !ruleId &&
          (!originalEdges.has(edge.id) ||
            (exception.kind === 'deadline' &&
              edge.flowKind === 'automatic_expiry')))) ||
    (!originalEdges.has(edge.id) &&
      edge.kind === 'plays_role' &&
      newCompensation(edge.sourceRef)) ||
    (!originalEdges.has(edge.id) &&
      edge.kind === 'references' &&
      edge.flowKind === 'primary' &&
      newCompensation(edge.targetRef) &&
      requests.has(edge.sourceRef) &&
      edge.sourceRef !== requestId);
  const sameOutside = <T extends { id: string }>(
    prior: readonly T[],
    next: readonly T[],
    allowed: (item: T) => boolean,
  ) =>
    equalJsonData(
      prior.filter((item) => !allowed(item)),
      next.filter((item) => !allowed(item)),
    );
  if (
    !sameOutside(before.rules, after.rules, ruleAllowed) ||
    !sameOutside(before.relationships, after.relationships, edgeAllowed) ||
    !sameOutside(before.entities, after.entities, ({ id }) => requests.has(id))
  )
    return false;
  const storyAllowed = (story: DomainModelDocument['stories'][number]) =>
    story.provenance === 'simulation' &&
    story.scenes.some(({ steps }) =>
      steps.some((step) => 'objectRef' in step && requests.has(step.objectRef)),
    );
  if (!sameOutside(before.stories, after.stories, storyAllowed)) return false;
  for (const story of before.stories) {
    if (!storyAllowed(story)) continue;
    const next = after.stories.find(({ id }) => id === story.id);
    if (
      !next ||
      !storyAllowed(next) ||
      !equalExcept(story, next, { scenes: true }) ||
      story.scenes.length !== next.scenes.length
    )
      return false;
    if (
      !story.scenes.every((scene, index) => {
        const other = next.scenes[index]!;
        if (!equalExcept(scene, other, { steps: true })) return false;
        const allowed = (step: (typeof scene.steps)[number]) =>
          'objectRef' in step && requests.has(step.objectRef);
        return sameOutside(scene.steps, other.steps, allowed);
      })
    )
      return false;
  }
  // Newly authored simulation may include a prerequisite contract or confirmation,
  // but must not enact another known request.
  return after.stories.every(
    (story) =>
      before.stories.some(({ id }) => id === story.id) ||
      (storyAllowed(story) &&
        !story.prerequisites?.length &&
        story.scenes.every(({ steps }) =>
          steps.every(
            (step) =>
              'objectRef' in step &&
              (requests.has(step.objectRef) ||
                !graph.fulfillmentDefinition(step.objectRef)),
          ),
        )),
  );
}
