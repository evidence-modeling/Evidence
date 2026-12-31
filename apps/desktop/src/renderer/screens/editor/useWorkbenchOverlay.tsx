import { useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@evidence/desktop-ui-kit';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { WorkbenchReading } from './useWorkbenchReading';

export function useWorkbenchOverlay({
  surfaces,
  annotations,
}: {
  surfaces: EditorSurfaces;
  annotations: WorkbenchReading;
}) {
  const { workspaceRef, layout } = surfaces;
  const { navigatorHandoff } = annotations;
  const searchRef = useRef<HTMLInputElement>(null);
  const closePaneRef = useRef<HTMLButtonElement>(null);
  const [searchRequest, setSearchRequest] = useState(0);
  const activeOverlay = layout.sidebarOverlay
    ? 'navigator'
    : layout.companionOverlay || layout.companionExpanded
      ? 'companion'
      : null;
  const previousOverlay = useRef(activeOverlay);
  const overlayOrigin = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (activeOverlay) {
      if (!previousOverlay.current) {
        const origin = document.activeElement;
        overlayOrigin.current =
          origin instanceof HTMLElement &&
          workspaceRef.current?.contains(origin)
            ? origin
            : null;
      }
      closePaneRef.current?.focus({ preventScroll: true });
    } else if (navigatorHandoff.current) {
      if (
        !workspaceRef.current
          ?.querySelector('[data-workbench-story-reading]')
          ?.contains(document.activeElement)
      )
        workspaceRef.current
          ?.querySelector<HTMLElement>(
            '[data-workbench-story-reading]:not([hidden])',
          )
          ?.focus({ preventScroll: true });
      navigatorHandoff.current = false;
    } else if (previousOverlay.current) {
      const origin = overlayOrigin.current;
      if (
        origin?.isConnected &&
        !origin.closest('[hidden], [inert], :disabled')
      )
        origin.focus({ preventScroll: true });
      if (!origin || document.activeElement !== origin)
        workspaceRef.current
          ?.querySelector<HTMLElement>('[data-workbench-trigger="more"]')
          ?.focus({ preventScroll: true });
    }
    if (!activeOverlay) overlayOrigin.current = null;
    previousOverlay.current = activeOverlay;
  }, [activeOverlay, workspaceRef, navigatorHandoff]);
  useLayoutEffect(() => {
    if (!searchRequest) return;
    searchRef.current?.focus({ preventScroll: true });
    searchRef.current?.select();
  }, [searchRequest]);
  const closeOverlayButton = (label: string) => (
    <Button
      ref={closePaneRef}
      size="icon"
      variant="ghost"
      aria-label={label}
      onClick={layout.closeOverlay}
    >
      <X aria-hidden="true" />
    </Button>
  );

  return { searchRef, setSearchRequest, activeOverlay, closeOverlayButton };
}

export type WorkbenchOverlay = ReturnType<typeof useWorkbenchOverlay>;
