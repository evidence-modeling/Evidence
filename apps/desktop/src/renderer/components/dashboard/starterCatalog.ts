import {
  businessCatalog,
  businessPresets,
  starterModelTemplates,
} from '@evidence/model-core';
import type { ProjectTemplateMeta } from '@evidence/desktop-contracts/projects';

export interface Scenario {
  id: string;
  title: string;
  description: string;
  brief: string;
  patternIds: readonly string[];
  template?: ProjectTemplateMeta;
}

const examples: Scenario[] = businessPresets.map(
  ({ id, label, content, patternIds }) => ({
    id,
    title: label,
    description: content,
    brief: content,
    patternIds,
  }),
);

export const quickExamples = examples.slice(0, 3);

export function businessStarters(templates: readonly ProjectTemplateMeta[]) {
  const byArchetype = new Map(
    templates.map((template) => [template.archetypeId, template]),
  );
  const scenarios: Scenario[] = businessCatalog.archetypes.map(
    ({ archetypeId, title, spine, assumption, patternIds }) => ({
      id: archetypeId,
      title,
      description: spine,
      brief: `${title}。业务主线为${spine}。\n待确认：${assumption}？`,
      patternIds,
      template: byArchetype.get(archetypeId),
    }),
  );
  scenarios.push(...examples);
  return {
    scenarios,
    suggested:
      scenarios.find(({ template }) => template)?.template ?? templates[0],
    unavailable: starterModelTemplates.flatMap((entry) => {
      if (templates.some(({ id }) => id === entry.id)) return [];
      if ('name' in entry) return entry.name;
      return (
        scenarios.find(({ id }) => id === entry.archetypeId)?.title ?? entry.id
      );
    }),
  };
}
