import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { authoredStories, type FlowScenarioTrace } from '@evidence/model-core';
import type { EditorSnapshot } from '@evidence/model-session/view';
import type { ModelingWorkbenchEvent } from '@evidence/protocol/modeling';
import type { StoryLocation } from '@evidence/desktop-feature-story';
import type { ContextKind } from '@evidence/schema';
import { storyRoleOf } from '@evidence/desktop-ui-kit';

type Commit = Extract<ModelingWorkbenchEvent, { kind: 'model.committed' }>;

function committedStory(
  receipt: Commit,
  snapshot: EditorSnapshot,
  flows: readonly FlowScenarioTrace[],
  contextKinds: ReadonlyMap<string, ContextKind>,
): StoryLocation | undefined {
  const checkpoint = snapshot.checkpoints.find(
    ({ turnId }) => turnId === receipt.checkpoint.id,
  );
  if (
    !checkpoint ||
    checkpoint.beforeDocument.stories.length ||
    checkpoint.beforeDocument.businessStories?.length ||
    checkpoint.beforeDocument.domainStories?.length ||
    checkpoint.beforeDocument.readStories.length
  )
    return;
  for (const role of ['journey', 'primary', 'pre_contract'] as const) {
    const kind = role === 'journey' ? 'journey' : 'story';
    const added =
      kind === 'journey'
        ? checkpoint.changes.addedJourneyIds
        : checkpoint.changes.addedStoryIds;
    const flowOf = (id: string) => {
      if (!added.includes(id)) return;
      if (
        kind === 'story' &&
        !snapshot.document.stories.some(
          (story) =>
            story.id === id &&
            storyRoleOf(story, contextKinds.get(story.primaryContextRef)) ===
              role,
        )
      )
        return;
      return flows.find(
        ({ flowId, source, journey }) =>
          flowId === id &&
          source === 'authored' &&
          !!journey === (kind === 'journey'),
      );
    };
    let unresolved = false;
    let flow: FlowScenarioTrace | undefined;
    let exact: string | undefined;
    for (const change of receipt.changes) {
      if (change.kind !== kind) continue;
      const location = receipt.locations?.[change.id];
      if (!location) {
        unresolved = true;
        continue;
      }
      if (location.kind !== 'flow' && location.kind !== 'step') continue;
      flow = flowOf(location.flowId);
      if (!flow) continue;
      if (location.kind === 'step') exact = location.stepRef;
      break;
    }
    if (!flow) {
      for (const { location } of receipt.steps ?? []) {
        if (location.kind !== 'step') continue;
        flow = flowOf(location.flowId);
        if (!flow) continue;
        exact = location.stepRef;
        break;
      }
    }
    // Change refs are opaque. Only the matching checkpoint can supply an ID
    // if the runtime could not resolve a concrete location for this change.
    if (!flow && unresolved) {
      for (const id of added) {
        const candidate = flowOf(id);
        if (!candidate) continue;
        if (flow) {
          flow = undefined;
          break;
        }
        flow = candidate;
      }
    }
    if (!flow) continue;
    const { flowId, steps, journey } = flow;
    let stepKey = steps.find(
      ({ ref, origin }) => ref === exact && (journey || origin === 'local'),
    )?.ref;
    if (!stepKey) {
      for (const { location } of receipt.steps ?? []) {
        if (location.kind !== 'step' || location.flowId !== flowId) continue;
        stepKey = steps.find(
          ({ ref, origin }) =>
            ref === location.stepRef && (journey || origin === 'local'),
        )?.ref;
        if (stepKey) break;
      }
    }
    return { flowId, stepKey, source: 'draft_landing' };
  }
  const authored = new Set(authoredStories(snapshot.document).map((s) => s.id));
  for (const location of [
    ...(receipt.steps ?? []).map((item) => item.location),
    ...Object.values(receipt.locations ?? {}),
  ]) {
    if (
      (location.kind === 'step' || location.kind === 'flow') &&
      authored.has(location.flowId) &&
      !flows.some(
        (flow) => flow.flowId === location.flowId && flow.source === 'authored',
      )
    )
      return {
        flowId: location.flowId,
        stepKey: location.kind === 'step' ? location.stepRef : undefined,
        source: 'draft_landing',
      };
  }
  return undefined;
}

export function useFirstDraftStory({
  enabled,
  initialRevision,
  initialHandle,
  handle,
  connected,
  canOpenStory,
  snapshot,
  flows,
  contextKinds,
  locate,
}: {
  enabled: boolean;
  initialRevision: number;
  initialHandle: string;
  handle: string;
  connected: boolean;
  canOpenStory: boolean;
  snapshot: EditorSnapshot;
  flows: readonly FlowScenarioTrace[];
  contextKinds: ReadonlyMap<string, ContextKind>;
  locate(location: StoryLocation): boolean;
}) {
  const [pending, setPending] = useState<Commit>();
  const consumed = useRef(false);
  const onModelCommitted = useCallback(
    (receipt: Commit) => {
      if (
        !consumed.current &&
        receipt.base.revision > initialRevision &&
        receipt.changes.some(
          ({ kind }) => kind === 'story' || kind === 'journey',
        )
      )
        setPending(receipt);
    },
    [initialRevision],
  );
  useLayoutEffect(() => {
    if (!pending || consumed.current) return;
    const sameWorkspace = connected && handle === initialHandle;
    const revision = pending.base.revision;
    if (
      sameWorkspace &&
      snapshot.revision <= revision &&
      snapshot.persistedRevision < revision
    )
      return;
    consumed.current = true;
    setPending(undefined);
    if (
      !sameWorkspace ||
      !canOpenStory ||
      snapshot.revision !== revision ||
      snapshot.currentCheckpointId !== pending.checkpoint.id
    )
      return;
    const location = committedStory(pending, snapshot, flows, contextKinds);
    if (location) locate(location);
  }, [
    canOpenStory,
    connected,
    contextKinds,
    flows,
    handle,
    initialHandle,
    locate,
    pending,
    snapshot,
  ]);
  return enabled ? onModelCommitted : undefined;
}
