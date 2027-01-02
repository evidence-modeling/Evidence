import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { FlowScenarioTrace, EvidenceStory } from '@evidence/model-core';
import type { EditorSnapshot } from '@evidence/model-session/view';
import type { ModelingWorkbenchEvent } from '@evidence/protocol/modeling';
import type { StoryLocation } from '@evidence/desktop-feature-story';
import type { ContextKind } from '@evidence/schema';
import { storyRoleOf } from '@evidence/desktop-ui-kit';

type Commit = Extract<ModelingWorkbenchEvent, { kind: 'model.committed' }>;

function committedStory(
  receipt: Commit,
  snapshot: EditorSnapshot,
  evidenceStories: readonly EvidenceStory[],
  flows: readonly FlowScenarioTrace[],
  contextKinds: ReadonlyMap<string, ContextKind>,
): StoryLocation | undefined {
  const checkpoint = snapshot.checkpoints.find(
    ({ turnId }) => turnId === receipt.checkpoint.id,
  );
  if (!checkpoint || checkpoint.beforeDocument.stories.length) return;
  const added = checkpoint.changes.addedStoryIds;
  for (const role of ['composition', 'primary', 'pre_contract'] as const) {
    const flowOf = (id: string) => {
      if (!added.includes(id)) return;
      if (
        role !== 'composition' &&
        !evidenceStories.some(
          (story) =>
            story.id === id &&
            storyRoleOf(story, contextKinds.get(story.primaryContextRef)) ===
              role,
        )
      )
        return;
      return flows.find(
        ({ flowId, source, composed }) =>
          flowId === id &&
          source === 'authored' &&
          !!composed === (role === 'composition'),
      );
    };
    let unresolved = false;
    let flow: FlowScenarioTrace | undefined;
    let exact: string | undefined;
    for (const change of receipt.changes) {
      if (change.kind !== 'story') continue;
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
    const { flowId, steps, composed } = flow;
    let stepKey = steps.find(
      ({ ref, origin }) => ref === exact && (composed || origin === 'local'),
    )?.ref;
    if (!stepKey) {
      for (const { location } of receipt.steps ?? []) {
        if (location.kind !== 'step' || location.flowId !== flowId) continue;
        stepKey = steps.find(
          ({ ref, origin }) =>
            ref === location.stepRef && (composed || origin === 'local'),
        )?.ref;
        if (stepKey) break;
      }
    }
    return { flowId, stepKey, source: 'draft_landing' };
  }
  const authored = new Set(snapshot.document.stories.map((s) => s.id));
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
  evidenceStories,
  flows,
  contextKinds,
  locate,
  onVerified,
}: {
  enabled: boolean;
  initialRevision: number;
  initialHandle: string;
  handle: string;
  connected: boolean;
  canOpenStory: boolean;
  snapshot: EditorSnapshot;
  evidenceStories: readonly EvidenceStory[];
  flows: readonly FlowScenarioTrace[];
  contextKinds: ReadonlyMap<string, ContextKind>;
  locate(location: StoryLocation): boolean;
  onVerified?(receipt: Commit, storyId: string): void;
}) {
  const [pending, setPending] = useState<Commit>();
  const consumed = useRef(false);
  const onModelCommitted = useCallback(
    (receipt: Commit) => {
      if (
        !consumed.current &&
        receipt.base.revision > initialRevision &&
        receipt.changes.some(({ kind }) => kind === 'story')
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
      snapshot.revision !== revision ||
      snapshot.currentCheckpointId !== pending.checkpoint.id
    )
      return;
    const location = committedStory(
      pending,
      snapshot,
      evidenceStories,
      flows,
      contextKinds,
    );
    if (location) {
      const added = snapshot.checkpoints.find(
        ({ turnId }) => turnId === pending.checkpoint.id,
      )?.changes.addedStoryIds;
      if (added?.length === 1 && added[0] === location.flowId)
        onVerified?.(pending, location.flowId);
      if (canOpenStory) locate(location);
    }
  }, [
    canOpenStory,
    connected,
    contextKinds,
    flows,
    handle,
    initialHandle,
    evidenceStories,
    locate,
    onVerified,
    pending,
    snapshot,
  ]);
  return enabled ? onModelCommitted : undefined;
}
