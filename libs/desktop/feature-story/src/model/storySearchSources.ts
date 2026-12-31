import {
  formatBusinessQuantity,
  storyExecutionPlan,
  storyExecutionRef,
  type StoryExecutionPlan,
  storyLocationKey,
  type WorkspaceSearchRecords,
} from '@evidence/model-core';
import type { DeliveryOccurrenceIndex } from '@evidence/acceptance-compiler';
import type { DeliveryReviewRoute } from '@evidence/desktop-contracts/delivery';
import {
  canonicalStepRef,
  type AttributeAST,
  type BusinessStory,
  type DomainModelDocument,
  type DomainStory,
  type FulfillmentStory,
  type StorySet,
} from '@evidence/schema';
import type { StorySearchResult } from './storySearch';

type SystemStory = DomainStory | FulfillmentStory;
type SourceStory = BusinessStory | SystemStory;

// Only index modeled amounts, never arbitrary example strings or numeric IDs.
export function searchableAmount(
  field: AttributeAST | undefined,
  value: unknown,
) {
  if (field?.valueType === 'money')
    return formatBusinessQuantity(field, value, 'symbol');
  if (field?.valueType !== 'int' && field?.valueType !== 'uint') return;
  // The receipt formatter converts explicitly declared minor units, leaving counts as-is.
  const formatted = formatBusinessQuantity(field, value, 'symbol');
  return formatted !== undefined && formatted !== String(value)
    ? formatted
    : undefined;
}

function storyRow(story: SourceStory): StorySearchResult {
  const { id, title, description, tags } = story;
  const groupId = JSON.stringify(['source', id]);
  return {
    id: groupId,
    breach:
      story.type === 'fulfillment_story' && story.kind === 'breach_branch',
    groupId,
    group: title,
    label: title,
    terms: [id, title, description ?? '', ...(tags ?? [])],
    destination: { kind: 'source', id },
  };
}

export interface SourceSearchIndex {
  roots: ReadonlyMap<string, StorySearchResult>;
  steps: ReadonlyMap<string, StorySearchResult>;
  fields: ReadonlySet<string>;
}

export function appendSourceStories(
  rows: StorySearchResult[],
  set: StorySet,
  records: WorkspaceSearchRecords,
  generated?: ReadonlySet<string>,
  delivery?: DeliveryOccurrenceIndex,
  document?: DomainModelDocument,
): SourceSearchIndex {
  const roots = new Map<string, StorySearchResult>();
  const steps = new Map<string, StorySearchResult>();
  const fields = new Set<string>();
  const systems = new Map<string, SystemStory>();
  for (const story of set.domainStories) systems.set(story.id, story);
  for (const story of set.fulfillmentStories) systems.set(story.id, story);
  const routes = new Map<string, DeliveryReviewRoute | null>();
  const bind = (ref: string, route: DeliveryReviewRoute) => {
    const previous = routes.get(ref);
    routes.set(
      ref,
      previous === undefined || previous === route ? route : null,
    );
  };
  if (delivery) {
    for (const route of delivery.routes.values()) {
      for (const use of route.operationUses ?? []) {
        if (use.origin === 'explicit')
          bind(canonicalStepRef(use.storyId, use.stepId), route);
      }
    }
    for (const { location, route } of delivery.readCalls())
      bind(location.stepKey, route);
  }
  const appendSteps = (
    id: string,
    row: StorySearchResult,
    system: SystemStory,
    scene?: BusinessStory['scenes'][number],
    sequence = 0,
    plan?: StoryExecutionPlan,
  ) => {
    for (const step of system.steps) {
      const position = `第 ${++sequence} 步`;
      const stepRef = canonicalStepRef(scene?.id ?? system.id, step.id);
      const entity = 'entityRef' in step ? step.entityRef : step.evidenceRef;
      const entityLabel = records.entity(entity)?.label ?? entity;
      const target =
        step.operation === 'issue' ? step.targetActorRef : undefined;
      const isQuery = step.operation === 'read' || step.operation === 'list';
      const label = `${entityLabel} · ${step.activity}`;
      const detail = scene ? `${position} · ${scene.title}` : position;
      const result: StorySearchResult = {
        ...row,
        id: JSON.stringify(['source', id, 'step', stepRef]),
        label,
        detail,
        terms: [
          label,
          stepRef,
          step.actorRef,
          records.entity(step.actorRef)?.label ?? '',
          target ?? '',
          (target && records.entity(target)?.label) ?? '',
          entity,
          step.operation,
          ...(isQuery ? ['查询', step.scope, step.halRel ?? ''] : []),
          ...('targetRef' in step ? [step.targetRef ?? ''] : []),
          ...('parentRef' in step ? [step.parentRef ?? ''] : []),
          ...(step.operation === 'issue' ? [step.narration ?? ''] : []),
        ],
        destination: {
          kind: 'source',
          id,
          sectionId: scene?.sectionId,
          stepRef,
        },
      };
      rows.push(result);
      const graphRef = plan ? storyExecutionRef(plan, stepRef) : stepRef;
      steps.set(storyLocationKey(id, graphRef), result);
      if (!scene && (isQuery || system.type === 'domain_story')) {
        const route = routes.get(stepRef);
        if (route) {
          const routeLabel = `${route.method.toUpperCase()} ${route.path}`;
          rows.push({
            ...result,
            id: JSON.stringify(['source', id, 'route', stepRef]),
            label: routeLabel,
            detail: label,
            terms: [routeLabel, route.id, route.operationId, route.summary],
            destination: { kind: 'route', id, routeId: route.id, stepRef },
          });
        }
      }
      if (!('values' in step) || !step.values) continue;
      for (const name of Object.keys(step.values)) {
        if (name === 'id' || name === 'ref') continue;
        fields.add(JSON.stringify([id, graphRef, name]));
        const field = records.field(entity, name);
        const fieldLabel = field?.label ?? name;
        const amount = searchableAmount(field, step.values[name]);
        const fieldDetail = [position, label, scene?.title]
          .filter(Boolean)
          .join(' · ');
        rows.push({
          ...result,
          id: JSON.stringify(['source', id, 'field', stepRef, name]),
          label: amount ? `${fieldLabel} · ${amount}` : fieldLabel,
          sourceField: amount ? '金额' : '字段',
          detail: fieldDetail,
          terms: amount
            ? [fieldLabel, name, amount, amount.replaceAll(',', '')]
            : [fieldLabel, name],
          fieldTerms: [fieldLabel, name],
          destination: {
            kind: 'source',
            id,
            sectionId: scene?.sectionId,
            stepRef,
            fieldName: name,
          },
        });
      }
    }
    return sequence;
  };
  for (const business of set.businessStories) {
    if (generated?.has(business.id)) continue;
    const row = storyRow(business);
    const plan =
      document && business.assembly
        ? storyExecutionPlan(document, business.id, set)
        : undefined;
    roots.set(business.id, row);
    rows.push(row);
    let terms: string[] = [];
    let sectionId: string | undefined;
    let number = 0;
    let sequence = 0;
    for (const scene of business.scenes) {
      if (sectionId !== scene.sectionId) {
        sectionId = scene.sectionId;
        const label = `${String(++number).padStart(2, '0')} ${scene.title}`;
        terms = [label, sectionId];
        rows.push({
          ...row,
          id: JSON.stringify(['source', business.id, 'section', sectionId]),
          label,
          terms,
          destination: { kind: 'source', id: business.id, sectionId },
        });
      }
      terms.push(scene.id);
      if (scene.kind === 'narrative') {
        rows.push({
          ...row,
          id: JSON.stringify(['source', business.id, 'narrative', scene.id]),
          label: scene.text,
          detail: scene.title,
          terms: [scene.text],
          destination: {
            kind: 'source',
            id: business.id,
            sectionId,
            stepRef: scene.id,
          },
        });
      } else {
        const system = systems.get(scene.storyRef);
        if (!generated?.has(scene.storyRef))
          terms.push(scene.storyRef, system?.title ?? '');
        if (system)
          sequence = appendSteps(
            business.id,
            row,
            system,
            scene,
            sequence,
            plan,
          );
      }
    }
  }
  for (const system of systems.values()) {
    if (generated?.has(system.id)) continue;
    const row = storyRow(system);
    roots.set(system.id, row);
    rows.push(row);
    appendSteps(system.id, row, system);
  }
  return { roots, steps, fields };
}
