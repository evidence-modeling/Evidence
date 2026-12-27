import { useRef, useState } from 'react';
import type { StoryFieldHop } from '@evidence/model-core';
import type { StoryReviewStage } from '@evidence/desktop-feature-story';
import type { EditorSurfaces } from './useEditorSurfaces';

export function useWorkbenchReading({
  surfaces,
}: {
  surfaces: EditorSurfaces;
}) {
  const { layout } = surfaces;
  const [commentListOpen, setCommentListOpen] = useState(false);
  const [rehearsalInteraction, setRehearsalInteraction] = useState(0);
  const interruptRehearsal = () =>
    setRehearsalInteraction((version) => version + 1);
  const [storyToolsOwner, setStoryToolsOwner] = useState<string>();

  const [commentPosition, setCommentPosition] =
    useState<
      React.ComponentProps<typeof StoryReviewStage>['commentListPosition']
    >();
  const [fieldReviewRequest, requestFieldReview] = useState(0);
  const [activeField, setActiveField] = useState<string>();
  const [traceHop, setTraceHop] = useState<StoryFieldHop>();

  const navigatorHandoff = useRef(false);
  const showLocatedStory = () => {
    if (!layout.sidebarOverlay) return;
    navigatorHandoff.current = true;
    layout.closeOverlay();
  };

  return {
    commentListOpen,
    setCommentListOpen,
    rehearsalInteraction,
    interruptRehearsal,
    storyToolsOwner,
    setStoryToolsOwner,
    commentPosition,
    setCommentPosition,
    fieldReviewRequest,
    requestFieldReview,
    activeField,
    setActiveField,
    traceHop,
    setTraceHop,
    navigatorHandoff,
    showLocatedStory,
  };
}

export type WorkbenchReading = ReturnType<typeof useWorkbenchReading>;
