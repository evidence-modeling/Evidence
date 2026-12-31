import type { DomainModelDocument } from '@evidence/schema';
import {
  expandJourney,
  JourneyLineageError,
} from '../queries/journeyLineage.js';
import { addIssue, type IssueContext, type ModelIndex } from './modelIndex.js';
import { validateStoryInstanceValues } from './validateStory.js';
import { storyCompositions } from '../story/storySourceBusiness.js';

export function validateJourneys(
  document: DomainModelDocument,
  outgoing: ModelIndex['outgoing'],
  ctx: IssueContext,
): void {
  const entities = new Map(
    document.entities.map((entity) => [entity.id, entity]),
  );
  const positions = new Map(document.businessStories?.map((s, i) => [s.id, i]));
  for (const journey of storyCompositions(document)) {
    const index = positions.get(journey.id)!;
    if (
      journey.status === 'NEEDS_REBIND' &&
      document.stories.some((s) => s.id === journey.rootStoryId)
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
            ['businessStories', index, 'assembly', 'rootStoryRef', ...path],
            message,
            journey.id,
          ),
      );
      for (const [ruleIndex, rule] of document.rules.entries()) {
        for (const [exampleIndex, example] of (
          rule.counterexamples ?? []
        ).entries()) {
          if (example.storyId !== journey.id) continue;
          if (
            steps.filter(({ step }) => step.id === example.atStepId).length !==
            1
          )
            addIssue(
              ctx,
              'rule.counterexample.unresolved',
              ['rules', ruleIndex, 'counterexamples', exampleIndex, 'atStepId'],
              `expected a unique step '${example.atStepId}' in journey '${journey.id}'`,
              rule.id,
            );
        }
      }
    } catch (error) {
      if (!(error instanceof JourneyLineageError)) throw error;
      addIssue(
        ctx,
        'journey.binding',
        [
          'businessStories',
          index,
          'assembly',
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
