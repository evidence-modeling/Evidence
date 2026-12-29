import type { EntityAST } from '@evidence/schema';
import { isStoryWorkObject } from '../queries/storyWorkObject.js';

export const isStoryInputResource = (entity: EntityAST | undefined): boolean =>
  entity?.category === 'participant' || isStoryWorkObject(entity);
