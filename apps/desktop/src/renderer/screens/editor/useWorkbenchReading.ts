import { useLayoutEffect, useRef, useState } from 'react';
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

  const [commentPosition, setCommentPosition] =
    useState<
      React.ComponentProps<typeof StoryReviewStage>['commentListPosition']
    >();
  const [requestedFieldReview, requestFieldReview] = useState(0);
  const [fieldReviewRequest, deliverFieldReview] = useState(0);
  // The command can also mount the review view. Deliver the new request after
  // that commit so later mounts still ignore previously handled requests.
  useLayoutEffect(() => {
    deliverFieldReview(requestedFieldReview);
  }, [requestedFieldReview]);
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
