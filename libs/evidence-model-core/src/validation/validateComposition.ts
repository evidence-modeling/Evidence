import { type IssuanceProgram } from '../story/programs/issuance.js';
import type { DomainModelDocument } from '@evidence/schema';
import {
  expandComposition,
  CompositionLineageError,
} from '../queries/compositionLineage.js';
import { addIssue, type IssueContext, type ModelIndex } from './modelIndex.js';
import { validateStoryInstanceValues } from './validateStory.js';
import { storyCompositions } from '../story/storyComposition.js';

export function validateCompositions(
  document: DomainModelDocument,
  facts: readonly IssuanceProgram[],
  outgoing: ModelIndex['outgoing'],
  ctx: IssueContext,
): void {
  const entities = new Map(
    document.entities.map((entity) => [entity.id, entity]),
  );
  const positions = new Map(document.stories.map((s, i) => [s.id, i]));
  for (const composition of storyCompositions(document)) {
    const index = positions.get(composition.id)!;
    if (
      composition.status === 'NEEDS_REBIND' &&
      facts.some((s) => s.id === composition.rootStoryId)
    )
      continue;
    try {
      const { steps } = expandComposition(document, composition);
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
            composition.id,
          ),
      );
    } catch (error) {
      if (!(error instanceof CompositionLineageError)) throw error;
      addIssue(
        ctx,
        'story.composition',
        [
          'stories',
          index,
          'composition',
          ...error.path.map((key) =>
            key === 'rootStoryId' ? 'rootStoryRef' : key,
          ),
        ],
        error.message,
        composition.id,
      );
    }
  }
}
