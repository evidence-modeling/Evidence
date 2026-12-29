import {
  expectedStoryRejectionStatus,
  isFulfillmentRequest,
  isStoryNavigationRead,
  type Delivery,
  type StorySet,
} from '@evidence/schema';
import { deliveryIssue, type DeliveryFact } from '../model/delivery.js';
import {
  addIssue,
  entityOf,
  type IssueContext,
  type ModelIndex,
} from './modelIndex.js';
import type { SourceIndex } from './validateStorySources.js';

/** A system template declares the input types. Only a concrete scene supplies its provenance. */
export function validateDelivery(
  sources: StorySet,
  systems: SourceIndex,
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
  const linked = new Set<string>();
  for (const [i, business] of sources.businessStories.entries()) {
    const prior = new Map<string, DeliveryFact>();
    const versions = new Map<DeliveryFact, { current: DeliveryFact }>();
    for (const [name, type] of Object.entries(business.inputs))
      prior.set(`input.${name}`, { id: `input.${name}`, type });
    for (const [j, scene] of business.scenes.entries()) {
      if (scene.kind === 'narrative') continue;
      const story = systems.get(scene.storyRef);
      if (!story) continue;
      linked.add(story.id);
      const local = new Map<string, DeliveryFact>();
      for (const [name, ref] of Object.entries(scene.bindings)) {
        const input = prior.get(ref);
        if (input) local.set(`input.${name}`, input);
      }
      const prefix = `${story.id}#`;
      const resolve = (ref: string) =>
        local.get(ref.startsWith(prefix) ? ref.slice(prefix.length) : ref);
      for (const step of story.steps) {
        if (expectedStoryRejectionStatus(step) || step.operation === 'list')
          continue;
        const id = `${scene.id}#${step.id}`;
        const type = 'entityRef' in step ? step.entityRef : step.evidenceRef;
        const uses = new Map<string, DeliveryFact>();
        if ('uses' in step)
          for (const [name, ref] of Object.entries(step.uses ?? {})) {
            const value = resolve(ref);
            if (value) uses.set(name, value);
          }
        const basedOn: DeliveryFact[] = [];
        if (step.operation === 'issue')
          for (const ref of step.basedOn ?? []) {
            const value = resolve(ref);
            if (value) basedOn.push(value);
          }
        const output: DeliveryFact = {
          id,
          type,
          operation: step.operation,
          asOf: step.asOf,
          uses,
          basedOn,
        };
        const target =
          'targetRef' in step && step.targetRef && !isStoryNavigationRead(step)
            ? resolve(step.targetRef)
            : undefined;
        // Updates change the existing resource across every alias. A receipt must still
        // bind the actual write output, not an input with the same ID or a stale version.
        if (target && step.operation !== 'read') {
          const version = versions.get(target) ?? { current: target };
          version.current.operation = undefined;
          version.current = output;
          versions.set(target, version);
          versions.set(output, version);
        }
        if (step.operation === 'delete') continue;
        const fact = step.operation === 'read' && target ? target : output;
        prior.set(id, fact);
        local.set(step.id, fact);
        const delivery = step.operation === 'issue' && declarations.get(type);
        if (!delivery) continue;
        const message = deliveryIssue(delivery, fact);
        if (message)
          addIssue(
            ctx,
            'businessStory.invalid',
            ['businessStories', i, 'scenes', j, 'bindings'],
            `${id}: ${message}`,
            business.id,
          );
      }
    }
  }
  for (const [i, story] of sources.fulfillmentStories.entries()) {
    if (linked.has(story.id)) continue;
    for (const [j, step] of story.steps.entries())
      if (
        step.operation === 'issue' &&
        declarations.has(step.evidenceRef) &&
        !expectedStoryRejectionStatus(step)
      )
        addIssue(
          ctx,
          'story.reference',
          ['fulfillmentStories', i, 'steps', j, 'uses'],
          'A successful delivery confirmation needs a business scene binding its request and resource write.',
          story.id,
        );
  }
}
