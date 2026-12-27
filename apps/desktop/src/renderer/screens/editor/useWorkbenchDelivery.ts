import { useCallback, useRef, useState } from 'react';
import {
  type DeliverySheet,
  useDeliveryHub,
  type DeliveryTab,
} from '@evidence/desktop-feature-delivery';
import type { remoteProjection } from '../../state/remoteProjection';
import type { useAiConfiguration } from '../../state/AiConfiguration';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';

export function useWorkbenchDelivery({
  projection,
  ai,
  surfaces,
  state,
  modeling,
}: {
  projection: ReturnType<typeof remoteProjection>;
  ai: ReturnType<typeof useAiConfiguration>;
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  modeling: EditorModeling;
}) {
  const { liveModel } = modeling;
  const [deliveryTab, setDeliveryTab] = useState<DeliveryTab>('openapi');
  const [deliveryTarget, setDeliveryTarget] =
    useState<React.ComponentProps<typeof DeliverySheet>['openTarget']>();
  const deliveryRequest = useRef(0);

  const { showDeliveryWorkspace } = surfaces;
  const openDeliveryArtifact = useCallback(
    (tab: DeliveryTab) => {
      setDeliveryTab(tab);
      setDeliveryTarget({});
      showDeliveryWorkspace();
    },
    [showDeliveryWorkspace],
  );

  const delivery = useDeliveryHub(
    window.evidenceAPI.projects,
    state.rootPath,
    state.runtimeConnected ? state.persistenceId : undefined,
    state.session,
    projection.baselineDocument,
    ai?.settingsRevision ?? 0,
  );
  const currentAnalysis =
    state.persistence.kind !== 'conflict' &&
    !delivery.stale &&
    delivery.analysis?.revision === liveModel.revision
      ? delivery.analysis
      : null;

  return {
    deliveryTab,
    setDeliveryTab,
    deliveryTarget,
    setDeliveryTarget,
    deliveryRequest,
    delivery,
    currentAnalysis,
    openDeliveryArtifact,
  };
}

export type WorkbenchDelivery = ReturnType<typeof useWorkbenchDelivery>;
