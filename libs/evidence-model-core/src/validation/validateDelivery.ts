import {
  expectedStoryRejectionStatus,
  isFulfillmentRequest,
  isStoryNavigationRead,
  type Delivery,
  type DomainModelDocument,
} from '@evidence/schema';
import { deliveryIssue, type DeliveryFact } from '../model/delivery.js';
import {
  addIssue,
  entityOf,
  type IssueContext,
  type ModelIndex,
} from './modelIndex.js';
import type { StoryExecutionPlan } from '../story/executionPlan.js';
import { storyStepPath } from './storyIssueLocation.js';

/** A system template declares the input types. Only a concrete scene supplies its provenance. */
export function validateDelivery(
  document: DomainModelDocument,
  plans: readonly StoryExecutionPlan[],
  index: ModelIndex,
  ctx: IssueContext,
) {
  const declarations = new Map<string, Delivery>();
  for (const { value, position } of index.entities.values()) {
    if (value.category !== 'evidence' || !value.delivery) continue;
    const delivery = value.delivery;
    declarations.set(value.id, delivery);
    const fail = (field: string, message: string) =>
      addIssue(
        ctx,
        'entity.shape',
        ['entities', position, 'delivery', field],
        message,
        value.id,
      );
    const request = entityOf(index, delivery.requestRef);
    if (
      !isFulfillmentRequest(request) ||
      request.contextRef !== value.contextRef ||
      !index.outgoing
        .get(value.id)
        ?.some(
          (edge) =>
            edge.kind === 'references' &&
            edge.targetRef === request.id &&
            (edge.flowKind ?? 'primary') === 'primary',
        )
    )
      fail(
        'requestRef',
        'Delivery must attest a directly referenced fulfillment request in this contract.',
      );
    const resource = entityOf(index, delivery.resourceRef);
    if (
      resource?.category !== 'participant' ||
      !resource.access?.some(
        ({ operation }) =>
          operation === 'create' ||
          operation === 'update' ||
          operation === 'replace',
      )
    )
      fail(
        'resourceRef',
        'The delivered resource must support creation or update.',
      );
    const names = [delivery.requestUse, ...(delivery.sharedUses ?? [])];
    if (new Set(names).size !== names.length)
      fail(
        'sharedUses',
        'The request and shared facts must have distinct names.',
      );
    const rules = new Set<string>();
    for (const ref of delivery.invariantRefs ?? []) {
      const rule = index.rules.get(ref);
      if (
        rules.has(ref) ||
        rule?.kind !== 'invariant' ||
        !(
          (rule.trigger.event === 'on_write' &&
            rule.trigger.subjectRef === delivery.resourceRef) ||
          (rule.trigger.event === 'on_emit' &&
            rule.trigger.subjectRef === value.id)
        )
      )
        fail(
          'invariantRefs',
          `'${ref}' must be a distinct invariant on this delivery write or confirmation.`,
        );
      rules.add(ref);
    }
  }
  if (!declarations.size) return;
  const linked = new Map<string, Set<string>>();
  for (const [i, plan] of plans.entries()) {
    const business = plan.source;
    if (!plan.composite) continue;
    const prior = new Map<string, DeliveryFact>();
    const versions = new Map<DeliveryFact, { current: DeliveryFact }>();
    for (const [name, type] of Object.entries(business.inputs))
      prior.set(`input.${name}`, { id: `input.${name}`, type });
    for (const row of plan.rows) {
      const { step, ref: id, entityRef: type } = row;
      const operation = 'workObjectRef' in step ? 'issue' : step.operation;
      if (expectedStoryRejectionStatus(step) || operation === 'list') continue;
      const uses = new Map<string, DeliveryFact>();
      for (const [name, ref] of Object.entries(row.uses)) {
        const value = prior.get(ref);
        if (value) uses.set(name, value);
      }
      const basedOn: DeliveryFact[] = [];
      for (const ref of row.basedOn) {
        const value = prior.get(ref);
        if (value) basedOn.push(value);
      }
      const output: DeliveryFact = {
        id,
        type,
        operation,
        asOf: step.asOf,
        uses,
        basedOn,
      };
      const target =
        row.targetRef && 'operation' in step && !isStoryNavigationRead(step)
          ? prior.get(row.targetRef)
          : undefined;
      // Aliases follow a changed resource, but only its latest actual write can certify delivery.
      if (target && operation !== 'read') {
        const version = versions.get(target) ?? { current: target };
        version.current.operation = undefined;
        version.current = output;
        versions.set(target, version);
        versions.set(output, version);
      }
      if (!row.output) continue;
      const fact = operation === 'read' && target ? target : output;
      prior.set(id, fact);
      const delivery = operation === 'issue' && declarations.get(type);
      if (!delivery) continue;
      let confirmations = linked.get(row.storyId);
      if (!confirmations) linked.set(row.storyId, (confirmations = new Set()));
      confirmations.add(row.stepId);
      const message = deliveryIssue(delivery, fact);
      if (message) {
        const alias = row.alias.slice(0, row.alias.indexOf('#'));
        const call = plan.timeline.find((entry) => entry.id === alias);
        const site = call && storyStepPath(business, call.path[0]!);
        addIssue(
          ctx,
          'businessStory.invalid',
          site
            ? [
                'stories',
                i,
                ...site,
                row.storyId === business.id ? 'uses' : 'bindings',
              ]
            : ['stories', i, 'composition'],
          `${id}: ${message}`,
          business.id,
        );
      }
    }
  }
  for (const [i, story] of document.stories.entries()) {
    const confirmations = linked.get(story.id);
    for (const [j, scene] of story.scenes.entries())
      for (const [k, step] of scene.steps.entries())
        if (
          step.kind === 'operation' &&
          step.operation.action === 'create' &&
          declarations.has(step.objectRef) &&
          !confirmations?.has(step.id) &&
          !expectedStoryRejectionStatus(step)
        )
          addIssue(
            ctx,
            'story.reference',
            ['stories', i, 'scenes', j, 'steps', k, 'uses'],
            'A successful delivery confirmation needs a business scene binding its request and resource write.',
            story.id,
          );
  }
}
