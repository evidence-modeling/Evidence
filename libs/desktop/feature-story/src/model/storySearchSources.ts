import {
  formatBusinessQuantity,
  type StoryExecutionPlan,
  storyLocationKey,
  type WorkspaceSearchRecords,
} from '@evidence/model-core';
import type { DeliveryOccurrenceIndex } from '@evidence/acceptance-compiler';
import type { DeliveryReviewRoute } from '@evidence/desktop-contracts/delivery';
import type { AttributeAST, Story } from '@evidence/schema';
import { storyReadingRows } from './storyReadingRows';
import type { StorySearchResult } from './storySearch';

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

function storyRow(story: Story): StorySearchResult {
  const { id, title, description, tags } = story;
  const groupId = JSON.stringify(['source', id]);
  return {
    id: groupId,
    breach: story.kind === 'breach_branch',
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
  plans: readonly StoryExecutionPlan[],
  records: WorkspaceSearchRecords,
  delivery?: DeliveryOccurrenceIndex,
): SourceSearchIndex {
  const roots = new Map<string, StorySearchResult>();
  const steps = new Map<string, StorySearchResult>();
  const fields = new Set<string>();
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
        if (use.origin === 'explicit' && use.instanceId)
          bind(use.instanceId, route);
      }
    }
    for (const { location, route } of delivery.readCalls())
      bind(location.flowId + '/' + location.stepKey, route);
  }
  const titles = new Map(plans.map(({ storyId, title }) => [storyId, title]));
  for (const plan of plans) {
    const { storyId: id, source } = plan;
    const row = storyRow(source);
    rows.push(row);
    roots.set(id, row);
    let sequence = 0;
    let section = 0;
    let current: string | undefined;
    let terms: string[] = [];
    for (const item of storyReadingRows(plan)) {
      const scene = plan.composite ? item : undefined;
      if (scene && current !== scene.sectionId) {
        current = scene.sectionId;
        const label = String(++section).padStart(2, '0') + ' ' + scene.title;
        terms = [label, current];
        rows.push({
          ...row,
          id: JSON.stringify(['source', id, 'section', current]),
          label,
          terms,
          destination: { kind: 'source', id, sectionId: current },
        });
      }
      if ('text' in item) {
        terms.push(item.id);
        rows.push({
          ...row,
          id: JSON.stringify(['source', id, 'narrative', item.id]),
          label: item.text,
          detail: item.title,
          terms: [item.text],
          destination: {
            kind: 'source',
            id,
            sectionId: item.sectionId,
            stepRef: item.id,
          },
        });
        continue;
      }
      const { alias: stepRef, ref: graphRef, entityRef: entity, step } = item;
      if (scene)
        terms.push(item.sceneId, item.storyId, titles.get(item.storyId) ?? '');
      const operation = 'operation' in step ? step.operation : 'issue';
      const position = '第 ' + ++sequence + ' 步';
      const entityLabel = records.entity(entity)?.label ?? entity;
      const target = 'targetActorRef' in step ? step.targetActorRef : undefined;
      const isQuery =
        'operation' in step &&
        (step.operation === 'read' || step.operation === 'list');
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
          operation,
          ...(isQuery ? ['查询', step.scope, step.halRel ?? ''] : []),
          ...('targetRef' in step ? [step.targetRef ?? ''] : []),
          ...('parentRef' in step ? [step.parentRef ?? ''] : []),
          ...('narration' in step ? [step.narration ?? ''] : []),
        ],
        destination: {
          kind: 'source',
          id,
          sectionId: scene?.sectionId,
          stepRef,
        },
      };
      rows.push(result);
      steps.set(storyLocationKey(id, graphRef), result);
      if (scene || isQuery || item.rootEntityRef) {
        const route = routes.get(item.instanceId);
        if (route) {
          const routeLabel = `${route.method.toUpperCase()} ${route.path}`;
          rows.push({
            ...result,
            id: JSON.stringify(['source', id, 'route', stepRef]),
            label: routeLabel,
            detail: label,
            terms: [routeLabel, route.id, route.operationId, route.summary],
            destination: {
              kind: 'route',
              id,
              routeId: route.id,
              stepRef:
                scene && plan.route !== 'graph' ? item.instanceId : graphRef,
            },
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
  }
  return { roots, steps, fields };
}
