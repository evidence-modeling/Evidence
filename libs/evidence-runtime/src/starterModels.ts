import {
  isProjectTemplateId,
  parseSourceDocument,
  starterModelTemplates,
  type ProjectTemplateId,
  type ProjectTemplateMeta,
} from '@evidence/model-core';
import { readRegularFile } from '@evidence/model-io';
import { resolve } from 'node:path';
import { ZodError } from 'zod';
import type { DomainModelDocument } from '@evidence/schema';
export type {
  ProjectTemplateId,
  ProjectTemplateMeta,
} from '@evidence/model-core';

export interface StarterContext {
  name: string;
  modelId: string;
}

export function createStarterModels(templateDirectory: string) {
  const documents = new Map<ProjectTemplateId, DomainModelDocument>();
  const templateDocument = (id: ProjectTemplateId): DomainModelDocument => {
    const cached = documents.get(id);
    if (cached) return cached;
    const source = readRegularFile(resolve(templateDirectory, id + '.json'));
    if (!source) throw new Error(`Missing starter model: ${id}`);
    const document = parseSourceDocument(JSON.parse(source.toString('utf8')));
    documents.set(id, document);
    return document;
  };

  const createStarterDocument = (
    templateId: ProjectTemplateId,
    context: StarterContext,
  ): DomainModelDocument => {
    if (!isProjectTemplateId(templateId))
      throw new Error('TEMPLATE_UNAVAILABLE');
    const document = structuredClone(templateDocument(templateId));
    document.manifest.id = context.modelId;
    document.manifest.name = context.name;
    return document;
  };

  const listProjectTemplates = (): readonly ProjectTemplateMeta[] =>
    starterModelTemplates.flatMap((template) => {
      let document: DomainModelDocument;
      try {
        document = templateDocument(template.id);
      } catch (error) {
        if (!(error instanceof ZodError)) throw error;
        return [];
      }
      return {
        ...template,
        name: 'name' in template ? template.name : document.manifest.name,
        description:
          'description' in template
            ? template.description
            : (document.manifest.description ?? ''),
        entityCount: document.entities.length,
        relationshipCount: document.relationships.length,
        ruleCount: document.rules.length,
      };
    });
  return { createStarterDocument, listProjectTemplates };
}
