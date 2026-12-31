import { useSyncExternalStore } from 'react';
import { selectStoryPlans, uniqueMatch } from '@evidence/model-core';
import type {
  EditorClient,
  TurnCheckpoint,
} from '@evidence/model-session/view';

export const checkpointFlowId = ({
  changes,
  afterDocument,
}: TurnCheckpoint) => {
  const changed = new Set([
    ...changes.addedStoryIds,
    ...changes.modifiedStoryIds,
  ]);
  const plans = selectStoryPlans(afterDocument, {
    rootsOnly: true,
    affected: changed,
  });
  const added = plans.filter(({ storyId }) =>
    changes.addedStoryIds.includes(storyId),
  );
  if (added.length) return uniqueMatch(added)?.storyId;
  if (changed.size) return uniqueMatch(plans)?.storyId;
  const affected = new Set(changes.affectedIds);
  return uniqueMatch(
    selectStoryPlans(afterDocument, { rootsOnly: true }).filter(({ rows }) =>
      rows.some(({ entityRef }) => affected.has(entityRef)),
    ),
  )?.storyId;
};

export const useTurnCheckpoints = (session: EditorClient) => {
  const history = useSyncExternalStore(
    session.subscribe,
    session.getCheckpoints,
  );
  const document = useSyncExternalStore(session.subscribe, session.getDocument);
  const latest = history.at(-1);
  return {
    history,
    latest,
    canRevert: latest?.afterDocument === document,
    revert: () =>
      latest?.afterDocument === session.getDocument() &&
      !!latest &&
      session.restoreCheckpoint(latest.turnId),
    restore: (id: string) => session.restoreCheckpoint(id, 'after'),
  };
};
