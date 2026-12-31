import { useSyncExternalStore } from 'react';
import { storyExecutionIndex } from '@evidence/model-core';
import type {
  EditorClient,
  TurnCheckpoint,
} from '@evidence/model-session/view';

export const checkpointFlowId = ({
  changes,
  afterDocument,
}: TurnCheckpoint) => {
  const changedStories = new Set([
    ...changes.addedStoryIds,
    ...changes.modifiedStoryIds,
  ]);
  const affected = new Set(changes.affectedIds);
  const { issueStories, businessStories } = storyExecutionIndex(afterDocument);
  const affectedStory = issueStories.find(({ steps }) =>
    steps.some(({ workObjectRef }) => affected.has(workObjectRef)),
  );
  return (
    businessStories.find(
      (s) => s.assembly && changes.addedStoryIds.includes(s.id),
    )?.id ??
    changes.addedStoryIds[0] ??
    businessStories.find(
      (s) => s.assembly && changes.modifiedStoryIds.includes(s.id),
    )?.id ??
    businessStories.find(
      ({ assembly }) => assembly && changedStories.has(assembly.rootStoryRef),
    )?.id ??
    changes.modifiedStoryIds[0] ??
    affectedStory?.id
  );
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
