import {
  AggregateStorySchema,
  DomainStoryASTSchema,
  type DomainModelDocument,
  isContextEntity,
  ReadStorySchema,
} from '@evidence/schema';
import { indexDomainHierarchies } from '../queries/domainHierarchy.js';
import {
  authoredStoryLinkIssues,
  issuanceFacts,
  queryPrograms,
  resourcePrograms,
} from '../story/operationFacts.js';
import { StorySourceProjectionError } from '../story/storySourceProjectionError.js';
import { selectStoryPlans } from '../story/selectStoryPlans.js';
import { programPath } from './storyIssueLocation.js';
import { validateEntities } from './validateEntity.js';
import {
  addIssue,
  entityOf,
  inlineScopes,
  type IssueContext,
  type ModelIndex,
} from './modelIndex.js';
import { validateRelationships } from './validateRelationship.js';
import { validateDerivedAttributes, validateRules } from './validateRule.js';
import { validateJourneys } from './validateJourney.js';
import { validateReadStories } from './validateReadStory.js';
import {
  validateDomainGraph,
  validateDomainStories,
} from './validateDomainStory.js';
import { validateStoryReview } from './validateStoryReview.js';
import {
  validateBreachFlow,
  validateEvidenceGraph,
} from './validateEvidenceGraph.js';
import { validateStories, validateUnlinkedSamples } from './validateStory.js';
import { validateStorySources } from './validateStorySources.js';
import { validateDelivery } from './validateDelivery.js';

/** Graph-level FM checks run only after every input has a typed Zod AST. */
export function refineDomainModel(
  document: DomainModelDocument,
  ctx: IssueContext,
  warnings?: IssueContext,
): void {
  const targetsOfEvidence = new Set<string>();
  const index: ModelIndex = {
    entities: new Map(),
    rules: new Map(),
    outgoing: Map.groupBy(document.relationships, ({ sourceRef }) => sourceRef),
    targetsOfEvidence,
  };
  const ids = new Set<string>();
  const keys = new Set<string>();

  for (const [position, entity] of document.entities.entries()) {
    if (ids.has(entity.id)) {
      addIssue(
        ctx,
        'id.duplicate',
        ['entities', position, 'id'],
        `duplicate id '${entity.id}' across model sources.`,
        entity.id,
      );
    } else {
      ids.add(entity.id);
      index.entities.set(entity.id, { value: entity, position });
    }
    if (keys.has(entity.key)) {
      addIssue(
        ctx,
        'key.duplicate',
        ['entities', position, 'key'],
        `duplicate entity key '${entity.key}'.`,
        entity.id,
      );
    }
    keys.add(entity.key);
    if (
      entity.aliases &&
      new Set(entity.aliases).size !== entity.aliases.length
    ) {
      addIssue(
        ctx,
        'entity.shape',
        ['entities', position, 'aliases'],
        'aliases must be unique non-empty strings.',
        entity.id,
      );
    }
  }
  for (const [position, relationship] of document.relationships.entries()) {
    if (
      relationship.kind === 'references' &&
      entityOf(index, relationship.sourceRef)?.category === 'evidence'
    )
      targetsOfEvidence.add(relationship.targetRef);
    if (ids.has(relationship.id)) {
      addIssue(
        ctx,
        'id.duplicate',
        ['relationships', position, 'id'],
        `duplicate id '${relationship.id}' across model sources.`,
        relationship.id,
      );
    } else {
      ids.add(relationship.id);
    }
  }
  for (const [position, rule] of document.rules.entries()) {
    if (ids.has(rule.id)) {
      addIssue(
        ctx,
        'id.duplicate',
        ['rules', position, 'id'],
        `duplicate id '${rule.id}' across model sources.`,
        rule.id,
      );
    } else {
      ids.add(rule.id);
      index.rules.set(rule.id, rule);
    }
  }

  if (
    new Set(document.manifest.entryContextRefs).size !==
    document.manifest.entryContextRefs.length
  ) {
    addIssue(
      ctx,
      'manifest.field',
      ['manifest', 'entryContextRefs'],
      'manifest entryContextRefs must be unique.',
    );
  }
  for (const ref of document.manifest.entryContextRefs) {
    if (!isContextEntity(entityOf(index, ref))) {
      addIssue(
        ctx,
        'manifest.entryContextRef',
        ['manifest', 'entryContextRefs'],
        `entryContextRef '${ref}' must reference a Context.`,
      );
    }
  }

  let hierarchies: ReturnType<typeof indexDomainHierarchies> | undefined;
  const hierarchyOf: ReturnType<typeof indexDomainHierarchies> = (context) =>
    (hierarchies ??= indexDomainHierarchies(document))(context);
  validateEntities(document, index, ctx);
  validateRelationships(document, index, ctx, hierarchyOf);
  validateEvidenceGraph(document, index, ctx);
  validateBreachFlow(document, index, ctx);
  for (const [position, story] of document.stories.entries()) {
    if (ids.has(story.id))
      addIssue(
        ctx,
        'id.duplicate',
        ['stories', position, 'id'],
        `duplicate id '${story.id}' across model sources.`,
        story.id,
      );
    ids.add(story.id);
  }
  const domainGraph = validateDomainGraph(document, ctx, hierarchyOf);
  let links;
  let facts;
  let resources;
  let queries;
  try {
    links = authoredStoryLinkIssues(document);
    facts = issuanceFacts(document);
    resources = resourcePrograms(document);
    queries = queryPrograms(document);
  } catch (error) {
    if (error instanceof StorySourceProjectionError) {
      addIssue(
        ctx,
        error.path.includes('bindings')
          ? 'businessStory.invalid'
          : 'story.reference',
        error.path,
        error.message,
        error.ownerId,
      );
    } else if (error instanceof Error) {
      addIssue(ctx, 'story.shape', ['stories'], error.message);
    } else throw error;
    validateUnlinkedSamples(document, index, ctx);
    validateRules(document, index, ctx, false);
    validateDerivedAttributes(index, ctx);
    return;
  }
  validateRules(document, index, ctx);
  validateDerivedAttributes(index, ctx);
  const plans = selectStoryPlans(document);
  const scopes = inlineScopes(plans);
  validateDomainStories(domainGraph, ctx, document, resources, scopes);
  validateReadStories(document, ctx, queries);
  validateStories(
    document,
    facts,
    queries,
    plans,
    scopes,
    domainGraph,
    index.outgoing,
    ctx,
    warnings,
  );
  validateJourneys(document, facts, index.outgoing, ctx);
  // Operation algorithms enforce extra invariants such as unique issuance
  // sequence numbers and valid storytelling anchors.
  for (const [programs, schema, code] of [
    [facts, DomainStoryASTSchema, 'story.shape'],
    [resources, AggregateStorySchema, 'domainStory.invalid'],
    [queries, ReadStorySchema, 'readStory.invalid'],
  ] as const) {
    for (const program of programs) {
      const parsed = schema.safeParse(program);
      if (parsed.success) continue;
      for (const issue of parsed.error.issues) {
        const path = issue.path.filter((part) => typeof part !== 'symbol');
        const at = programPath(document, program, path);
        if (issue.code === 'unrecognized_keys') {
          for (const key of issue.keys)
            addIssue(ctx, code, [...at, key], issue.message, program.id);
        } else addIssue(ctx, code, at, issue.message, program.id);
      }
    }
  }
  validateStorySources(document, plans, scopes, links, index, domainGraph, ctx);
  validateDelivery(document, plans, index, ctx);
  validateStoryReview(document, index, ctx, ids);
}
