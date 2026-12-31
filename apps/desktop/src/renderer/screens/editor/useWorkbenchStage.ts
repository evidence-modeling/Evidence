import { useLayoutEffect, useMemo, useState } from 'react';
import { projectBoundaryIndependence } from '@evidence/model-core';
import { isContextEntity } from '@evidence/schema';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorPlayback } from './useEditorPlayback';
import type { SourceStories } from './useSourceStories';

export function useWorkbenchStage({
  surfaces,
  state,
  storyHandle,
  playback,
  sources,
}: {
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  storyHandle: string | undefined;
  playback: EditorPlayback;
  sources: SourceStories;
}) {
  const { selectedFlowId, tool } = surfaces;
  const { story } = playback;
  const glossaryPreview =
    tool.visit?.target.kind === 'sample'
      ? tool.visit.target.preview
      : undefined;

  const [announcement, setAnnouncement] = useState('');
  const domain = surfaces.domainFocus;
  const resetSceneTrial = story.resetSceneTrial;
  useLayoutEffect(() => {
    if (domain) resetSceneTrial();
  }, [domain, resetSceneTrial]);
  const contextRef = domain?.contextRef;
  const boundary = useMemo(
    () =>
      contextRef === undefined
        ? null
        : projectBoundaryIndependence(state.graph, contextRef),
    [state.graph, contextRef],
  );
  useLayoutEffect(() => {
    if (domain && !isContextEntity(state.graph.getEntity(domain.contextRef))) {
      surfaces.exitDomain();
      setAnnouncement('原边界已删除，已返回来源故事。');
    }
  }, [domain, state.graph, surfaces]);
  const comparison =
    surfaces.stageView.kind === 'variation_compare'
      ? surfaces.stageView
      : undefined;
  const comparisonSource = {
    compare: window.evidenceAPI.story.compare,
    handle: storyHandle,
    rootPath: state.rootPath,
    revision: state.persistenceRevision,
    document: state.document,
  };
  const domainStories = sources.domainStories.filter(
    (item) =>
      item.contextRef === domain?.contextRef && !sources.generated.has(item.id),
  );
  const lifecycle =
    domainStories.find((item) => item.id === domain?.domainStoryId) ??
    domainStories[0];
  const activeStory = playback.localFlows.find(
    ({ flowId }) => flowId === selectedFlowId,
  );

  useLayoutEffect(() => {
    if (
      !domain?.domainStoryId ||
      domainStories.some(({ id }) => id === domain.domainStoryId)
    )
      return;
    surfaces.selectDomainStory();
    setAnnouncement('原故事已删除，已返回所属边界。');
  }, [domain, domainStories, surfaces]);

  return {
    glossaryPreview,
    announcement,
    setAnnouncement,
    domain,
    boundary,
    comparison,
    comparisonSource,
    domainStories,
    allDomainStories: sources.domainStories,
    lifecycle,
    activeStory,
  };
}

export type WorkbenchStage = ReturnType<typeof useWorkbenchStage>;
