import {
  semanticTermKey,
  type GlossaryOccurrence,
  type GlossaryProjection,
  type GlossaryRouteIndex,
  type GlossaryStoryIndex,
  type GlossaryTerm,
  type WorkspaceSearchRecords,
} from '@evidence/model-core';
import { canonicalStepRef, type StorySet } from '@evidence/schema';

export type StoryOccurrence = GlossaryOccurrence & {
  query?: {
    domain: boolean;
    operation: 'read' | 'list';
    activity: string;
  };
};

/** Keep indexed locations intact, including their snapshot, and fill in reads
 * stored directly among domain mutations rather than in the query index. */
export function glossaryStorySources(
  records: WorkspaceSearchRecords,
  sources: StorySet,
): GlossaryStoryIndex {
  const index = records.stories;
  const reads = new Map<string, Map<string, StoryOccurrence>>();
  const issuePositions = new Map<string, number>();
  for (const stories of [sources.domainStories, sources.fulfillmentStories]) {
    for (const story of stories) {
      let hasRead = false;
      for (const [position, step] of story.steps.entries()) {
        if (step.operation !== 'read' && step.operation !== 'list') {
          if (hasRead && step.operation === 'issue')
            issuePositions.set(
              canonicalStepRef(story.id, step.id),
              position + 1,
            );
          continue;
        }
        hasRead = true;
        const entityId =
          'entityRef' in step ? step.entityRef : step.evidenceRef;
        const entity = records.entity(entityId);
        if (!entity) continue;
        const stepKey = canonicalStepRef(story.id, step.id);
        let group = reads.get(entityId);
        if (!group) reads.set(entityId, (group = new Map()));
        group.set(stepKey, {
          flowId: story.id,
          storyId: story.id,
          flowTitle: story.title,
          stepKey,
          authorStepRef: stepKey,
          sourceKind: 'read',
          read: true,
          evidenceKind: 'read-only',
          ordinal: position + 1,
          entityId,
          entityLabel: entity.label,
          query: {
            domain: story.type === 'domain_story',
            operation: step.operation,
            activity: step.activity,
          },
        });
      }
    }
  }
  if (!reads.size) return index;
  const byEntity = new Map(index.byEntity);
  const byTerm = new Map(index.byTerm);
  const searchTerms = new Map(index.searchTerms);
  const receiptSearchTerms = new Map(index.receiptSearchTerms);
  const definitionCounts = new Map(index.definitionCounts);
  // The graph counts only issued facts. A query between them also occupies a
  // source position, including when an issue is shown through a field or role.
  if (issuePositions.size) {
    const replacements = new Map<GlossaryOccurrence, GlossaryOccurrence>();
    for (const locations of [byEntity, byTerm]) {
      for (const [key, entries] of locations) {
        let updated: GlossaryOccurrence[] | undefined;
        for (const [index, entry] of entries.entries()) {
          if (entry.preview || entry.journey || entry.read) continue;
          const ordinal = issuePositions.get(
            entry.authorStepRef ?? entry.stepKey,
          );
          if (ordinal === undefined || ordinal === entry.ordinal) continue;
          updated ??= entries.slice();
          const replacement = replacements.get(entry) ?? { ...entry, ordinal };
          replacements.set(entry, replacement);
          updated[index] = replacement;
        }
        if (updated) locations.set(key, updated);
      }
    }
  }
  for (const [entityId, queries] of reads) {
    const key = semanticTermKey({ kind: 'object', entityId });
    const entries = byEntity.get(entityId) ?? [];
    const groups = new Map<string, StoryOccurrence[]>();
    const add = (item: StoryOccurrence) => {
      const group = groups.get(item.flowId);
      if (group) group.push(item);
      else groups.set(item.flowId, [item]);
    };
    for (const entry of entries) {
      const source = entry.read && queries.get(entry.stepKey);
      if (source) queries.set(entry.stepKey, { ...entry, ...source });
      else add(entry);
    }
    const captions = new Set(index.receiptSearchTerms.get(entityId));
    const terms = new Set(index.searchTerms.get(key));
    for (const query of queries.values()) {
      add(query);
      for (const value of [
        query.stepKey,
        query.flowTitle,
        query.query?.activity,
        `第 ${query.ordinal} 步 ${query.entityLabel}`,
      ]) {
        if (!value) continue;
        const term = value.toLowerCase();
        captions.add(term);
        terms.add(term);
      }
    }
    const locations: StoryOccurrence[] = [];
    for (const group of groups.values()) {
      if (group.length > 1 && group.some(({ read }) => read))
        group.sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
      locations.push(...group);
    }
    byEntity.set(entityId, locations);
    byTerm.set(key, locations);
    receiptSearchTerms.set(entityId, captions);
    searchTerms.set(key, [...terms]);
    definitionCounts.set(key, (definitionCounts.get(key) ?? 0) + queries.size);
  }
  return {
    byEntity,
    byTerm,
    searchTerms,
    receiptSearchTerms,
    definitionCounts,
  };
}

export function searchGlossary(
  projection: GlossaryProjection,
  query: string,
  stories?: GlossaryStoryIndex,
  routes?: GlossaryRouteIndex,
): readonly GlossaryTerm[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return projection.terms;
  const exact: GlossaryTerm[] = [];
  const related: GlossaryTerm[] = [];
  for (const [key, term] of projection.byKey) {
    const hostId = term.kind === 'rule' ? undefined : term.entity.id;
    if (term.exactTerms.includes(needle)) exact.push(term);
    else if (
      term.searchTerms.some((candidate) => candidate.includes(needle)) ||
      (term.kind === 'object' &&
        term.relationshipTerms.some((candidate) =>
          candidate.includes(needle),
        )) ||
      stories?.searchTerms
        .get(key)
        ?.some((candidate) => candidate.includes(needle)) ||
      (hostId &&
        routes
          ?.get(hostId)
          ?.some(({ searchTerm }) => searchTerm.includes(needle)))
    )
      related.push(term);
  }
  return [...exact, ...related];
}
