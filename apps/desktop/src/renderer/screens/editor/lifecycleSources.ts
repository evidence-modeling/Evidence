import type { LifecycleSource } from '@evidence/desktop-feature-story';
import type { DomainGraph, FlowScenarioTrace } from '@evidence/model-core';
import { isAttributeSourceReference } from '@evidence/schema';

export function lifecycleSources(
  graph: DomainGraph,
  flows: readonly FlowScenarioTrace[],
  contextRef: string,
  entityRef?: string,
): LifecycleSource[] {
  const sources: LifecycleSource[] = [];
  const entityFields = graph.getEntity(entityRef ?? '')?.attributes ?? [];
  for (const flow of flows) {
    if (flow.source !== 'authored' || flow.composed) continue;
    for (const step of flow.steps) {
      if (step.origin !== 'local') continue;
      const attributes = graph.getEntity(step.objectRef)?.attributes ?? [];
      const fields = new Set<string>();
      for (const field of entityFields) {
        if (
          isAttributeSourceReference(field.source) &&
          field.source.entityRef === step.objectRef
        )
          fields.add(field.source.attribute);
      }
      for (const { name, source } of attributes) {
        if (
          entityRef &&
          isAttributeSourceReference(source) &&
          source.entityRef === entityRef
        )
          fields.add(name);
      }
      const locate = (fieldName?: string, fieldLabel?: string) => {
        sources.push({
          flowId: flow.flowId,
          stepRef: step.ref,
          fieldName,
          label: `${flow.flowTitle} · 第 ${step.sequence} 步 · ${step.entityLabel}${fieldName ? ` · ${fieldLabel ?? fieldName}` : ''}`,
        });
      };
      if (fields.size) {
        for (const field of attributes) {
          if (fields.has(field.name)) locate(field.name, field.label);
        }
      } else if (
        step.contextRef === contextRef ||
        step.objectRef === entityRef
      ) {
        locate();
      }
    }
  }
  return sources;
}
