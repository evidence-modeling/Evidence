import type { DomainModelDocument, DomainStoryAST } from '@evidence/schema';
import {
  expandJourney,
  JourneyLineageError,
} from '../queries/journeyLineage.js';
import { addIssue, type IssueContext, type ModelIndex } from './modelIndex.js';
import { validateStoryInstanceValues } from './validateStory.js';
import { storyCompositions } from '../story/storySourceBusiness.js';

export function validateJourneys(
  document: DomainModelDocument,
  facts: readonly DomainStoryAST[],
  outgoing: ModelIndex['outgoing'],
  ctx: IssueContext,
): void {
  const entities = new Map(
    document.entities.map((entity) => [entity.id, entity]),
  );
  const positions = new Map(document.stories.map((s, i) => [s.id, i]));
  for (const journey of storyCompositions(document)) {
    const index = positions.get(journey.id)!;
    if (
      journey.status === 'NEEDS_REBIND' &&
      facts.some((s) => s.id === journey.rootStoryId)
    )
      continue;
    try {
      const { steps } = expandJourney(document, journey);
      validateStoryInstanceValues(
        steps,
        document,
        entities,
        outgoing,
        (code, path, message) =>
          addIssue(
            ctx,
            code,
            ['stories', index, 'composition', 'rootStoryRef', ...path],
            message,
            journey.id,
          ),
      );
    } catch (error) {
      if (!(error instanceof JourneyLineageError)) throw error;
      addIssue(
        ctx,
        'journey.binding',
        [
          'stories',
          index,
          'composition',
          ...error.path.map((key) =>
            key === 'rootStoryId' ? 'rootStoryRef' : key,
          ),
        ],
        error.message,
        journey.id,
      );
    }
  }
}
