import type {
  FlowScenarioTrace,
  DomainGraph,
  ValidationResult,
} from '@evidence/model-core';
import type { remoteProjection } from './remoteProjection';
import { createActor, type ActorRefFrom, type SnapshotFrom } from 'xstate';
import {
  editorPersistence,
  errorMessage,
  initialStatus,
  lostBinding,
} from './editorPersistence';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  ModelSelection,
  EditorClient,
} from '@evidence/model-session/view';
import type { DomainModelDocument } from '@evidence/schema';
import type {
  CanvasSemanticIndex,
  CollapsedContextProjection,
  DomainGraphLayout,
} from '@evidence/canvas-interaction';
import type {
  EvidenceProjectSummary,
  PersistenceState,
} from '@evidence/desktop-contracts/projects';
import { useCanvasProjection } from '@evidence/desktop-feature-canvas';

const EXPANDED: ReadonlySet<string> = new Set();

export interface EditorSessionState {
  project: EvidenceProjectSummary;
  rootPath: string;
  session: EditorClient;
  flows: readonly FlowScenarioTrace[];
  pauseEdits: () => Promise<() => void>;
  document: DomainModelDocument;
  graph: DomainGraph;
  semantics: CanvasSemanticIndex;
  canvas: {
    projection: CollapsedContextProjection;
    layout: DomainGraphLayout;
    layoutError: string | null;
  };
  selection: ModelSelection;
  canUndo: boolean;
  canRedo: boolean;
  validation: ValidationResult;
  persistence: PersistenceState;
  persistenceId: string;
  persistenceRevision: number;
  persistedRevision: number;
  sourceDigest: string;
  runtimeConnected: boolean;
  reloadError: string | null;
  syncFailed: boolean;
}

export interface EditorSessionController {
  state: EditorSessionState;
  flush: () => void;
  reloadFromDisk: (sourceDigest: string) => void;
  retryLayout: () => void;
  refreshProjection: () => Promise<void>;
}

export const useEditorSession = (
  project: EvidenceProjectSummary,
  projection: ReturnType<typeof remoteProjection>,
  collapsedContextIds: ReadonlySet<string> = EXPANDED,
): EditorSessionController => {
  const { client: session, handle: persistenceId } = projection;
  const [version, forceRender] = useState(0);
  const [layoutGeneration, setLayoutGeneration] = useState(0);
  const actor = useRef<ActorRefFrom<typeof editorPersistence>>(null);
  const [save, setSave] = useState<SnapshotFrom<typeof editorPersistence>>();
  useLayoutEffect(() => {
    const next = createActor(editorPersistence, {
      input: { projection, root: project.rootPath, handle: projection.handle },
    });
    const subscription = next.subscribe(setSave);
    const stop = session.subscribe(() => forceRender((value) => value + 1));
    actor.current = next.start();
    const protectDraft = (event: BeforeUnloadEvent) => {
      const current = next.getSnapshot();
      if (
        !current.matches({ connected: 'ready' }) ||
        current.context.status.kind !== 'persisted' ||
        session.isDocumentLocked()
      ) {
        event.preventDefault();
        event.returnValue = false;
      }
    };
    window.addEventListener('beforeunload', protectDraft);
    return () => {
      window.removeEventListener('beforeunload', protectDraft);
      actor.current = null;
      stop();
      subscription.unsubscribe();
      next.stop();
    };
  }, [projection, session, project.rootPath]);
  const status = save?.context.status ?? initialStatus(projection);
  const connected = status.kind !== 'unknown';
  const syncError = connected ? save?.context.syncError : null;
  const reloadError = syncError ?? save?.context.error ?? null;
  const revision = session.revision();
  const flush = useCallback(
    () => actor.current?.send({ type: 'FLUSH', handle: persistenceId }),
    [persistenceId],
  );
  const reloadFromDisk = useCallback(
    (sourceDigest: string) =>
      actor.current?.send({
        type: 'RELOAD',
        handle: persistenceId,
        sourceDigest,
        revision,
      }),
    [persistenceId, revision],
  );
  const refreshProjection = useCallback(async () => {
    const current = actor.current;
    if (
      !current?.getSnapshot().matches('connected') ||
      projection.handle !== persistenceId
    )
      return;
    try {
      await projection.refresh();
      if (projection.handle !== persistenceId) return;
      const status =
        await window.evidenceAPI.projects.readPersistenceStatus(persistenceId);
      if (status) current.send({ type: 'STATUS', status });
      current.send({ type: 'REFRESH', handle: persistenceId, error: null });
    } catch (error) {
      if (lostBinding(error)) {
        current.send({ type: 'DISCONNECT', handle: persistenceId });
        return;
      }
      current.send({
        type: 'REFRESH',
        handle: persistenceId,
        error: errorMessage(error),
      });
    }
  }, [projection, persistenceId]);
  const snapshot = useMemo(() => {
    void version;
    return {
      project,
      rootPath: project.rootPath,
      session,
      document: session.getDocument(),
      flows: projection.state().flows ?? [],
      graph: session.getGraph(),
      selection: session.getSelection(),
      canUndo: session.canUndo(),
      canRedo: session.canRedo(),
      validation: session.validate(),
    };
  }, [project, projection, session, version]);
  const { semantics, canvas } = useCanvasProjection(
    snapshot.graph,
    collapsedContextIds,
    layoutGeneration,
  );
  return {
    state: {
      ...snapshot,
      semantics,
      canvas,
      persistence: status,
      persistenceId,
      pauseEdits: async () => {
        const handle = projection.handle;
        projection.setLocked(true);
        await projection.drain();
        return () => {
          if (
            projection.handle === handle &&
            actor.current?.getSnapshot().matches('connected')
          )
            projection.setLocked(false);
        };
      },
      persistenceRevision: revision,
      persistedRevision: projection.state().persistedRevision,
      sourceDigest: projection.state().sourceDigest,
      runtimeConnected: connected,
      reloadError,
      syncFailed: syncError != null,
    },
    flush,
    reloadFromDisk,
    refreshProjection,
    retryLayout: () => setLayoutGeneration((generation) => generation + 1),
  };
};
