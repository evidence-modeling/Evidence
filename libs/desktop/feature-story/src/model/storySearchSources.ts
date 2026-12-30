import {
  formatBusinessQuantity,
  type WorkspaceSearchRecords,
} from '@evidence/model-core';
import type { DeliveryOccurrenceIndex } from '@evidence/acceptance-compiler';
import type { DeliveryReviewRoute } from '@evidence/desktop-contracts/delivery';
import {
  canonicalStepRef,
  type BusinessStory,
  type DomainStory,
  type FulfillmentStory,
  type StorySet,
} from '@evidence/schema';
import type { StorySearchResult } from './storySearch';

type SystemStory = DomainStory | FulfillmentStory;
type SourceStory = BusinessStory | SystemStory;

export function businessSections({ scenes }: BusinessStory) {
  return scenes.filter(
    (scene, i) => scene.sectionId !== scenes[i - 1]?.sectionId,
  );
}

function storyRow(story: SourceStory): StorySearchResult {
  const { id, title, description, tags } = story;
  const type =
    story.type === 'business_story'
      ? 'business'
      : story.type === 'domain_story'
        ? 'domain'
        : 'fulfillment';
  const detail = {
    business: '业务故事',
    domain: '领域故事',
    fulfillment: '履约故事',
  }[type];
  const groupId = JSON.stringify(['source', id]);
  return {
    id: groupId,
    type,
    breach:
      story.type === 'fulfillment_story' && story.kind === 'breach_branch',
    groupId,
    group: title,
    label: title,
    detail,
    terms: [id, title, description ?? '', ...(tags ?? [])],
    destination: { kind: 'source', id },
  };
}

export function appendSourceStories(
  rows: StorySearchResult[],
  set: StorySet,
  records: WorkspaceSearchRecords,
  engineering: boolean,
  delivery?: DeliveryOccurrenceIndex,
) {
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
  ) => {
    for (const step of system.steps) {
      const stepRef = canonicalStepRef(scene?.id ?? system.id, step.id);
      const entity = 'entityRef' in step ? step.entityRef : step.evidenceRef;
      const entityLabel = records.entity(entity)?.label ?? entity;
      const target =
        step.operation === 'issue' ? step.targetActorRef : undefined;
      const isQuery = step.operation === 'read' || step.operation === 'list';
      const label = `${entityLabel} · ${step.activity}`;
      const detail = scene?.title ?? row.detail;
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
        const field = records.field(entity, name);
        const fieldLabel = field?.label ?? name;
        const amount =
          field?.valueType === 'money'
            ? formatBusinessQuantity(field, step.values[name], 'symbol')
            : undefined;
        const fieldDetail = [amount, label, scene?.title]
          .filter(Boolean)
          .join(' · ');
        rows.push({
          ...result,
          id: JSON.stringify(['source', id, 'field', stepRef, name]),
          label: fieldLabel,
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
  };
  for (const business of set.businessStories) {
    const row = storyRow(business);
    rows.push(row);
    let terms: string[] = [];
    let sectionId: string | undefined;
    let number = 0;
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
        terms.push(scene.text);
      } else {
        const system = systems.get(scene.storyRef);
        terms.push(scene.storyRef, system?.title ?? '');
        if (system) appendSteps(business.id, row, system, scene);
      }
    }
  }
  if (!engineering) return;
  for (const system of systems.values()) {
    const row = storyRow(system);
    rows.push(row);
    appendSteps(system.id, row, system);
  }
}
