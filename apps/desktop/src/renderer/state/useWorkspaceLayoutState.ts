import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { WorkbenchLens } from './useWorkbenchLens';
import {
  MAX_COMPANION_PERCENT,
  MIN_COMPANION_WIDTH,
  MIN_NAVIGATOR_WIDTH,
  MIN_STORY_WIDTH,
  workspacePaneWidths,
} from './workspacePaneWidths';

const COMPANION_BREAKPOINT = 1180;
const NAVIGATOR_BREAKPOINT = 920;
const CHAIN_BREAKPOINT = 1360;

function useWorkspaceWidth() {
  const workspaceRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(window.innerWidth);
  useLayoutEffect(() => {
    const measure = () =>
      setWidth(workspaceRef.current?.clientWidth || window.innerWidth);
    measure();
    const observer = new ResizeObserver(measure);
    if (workspaceRef.current) observer.observe(workspaceRef.current);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
  return { width, workspaceRef };
}

// Freeze the expanded inner box while its grid track closes.
function usePaneWidth(open: boolean, target: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const pane = ref.current;
    if (!pane) return;
    if (open || !pane.style.width) pane.style.width = target;
    if (!open) pane.style.width = `${pane.getBoundingClientRect().width}px`;
  }, [open, target]);
  return ref;
}

type Side = 'navigator' | 'companion';

export const useWorkspaceLayoutState = (
  lens: WorkbenchLens = 'business',
  chainDebugOpen = false,
) => {
  const { width, workspaceRef } = useWorkspaceWidth();
  const navigatorTemporary = width < NAVIGATOR_BREAKPOINT;
  const companionTemporary = width < COMPANION_BREAKPOINT;
  const narrowWithChain =
    width < CHAIN_BREAKPOINT && chainDebugOpen && lens === 'engineering';
  const [overlay, setOverlay] = useState<Side | null>(null);
  const [navigatorOverride, setNavigatorWidth] = useState<number>();
  const [companionOverride, setCompanionWidth] = useState<number>();
  const defaults = workspacePaneWidths(width);
  const [focusedReading, setFocusedReading] = useState(false);
  const navigatorWidth = focusedReading
    ? 208
    : (navigatorOverride ?? defaults.navigator);
  const companionWidth = companionOverride ?? defaults.companion;
  const [navigatorPins, setNavigatorPins] = useState<
    Partial<Record<WorkbenchLens, boolean>>
  >({});
  const [companionPins, setCompanionPins] = useState<
    Partial<Record<WorkbenchLens, boolean>>
  >({});
  const navigatorPinned = navigatorPins[lens] ?? true;
  const companionPinned = companionPins[lens] ?? lens === 'engineering';

  useLayoutEffect(() => {
    setOverlay((current) => {
      if (current === 'navigator' && !navigatorTemporary) return null;
      if (current === 'companion' && !companionTemporary) return null;
      return current;
    });
  }, [navigatorTemporary, companionTemporary]);
  useLayoutEffect(() => {
    if (narrowWithChain) {
      setFocusedReading(false);
      setNavigatorPins((pins) => ({ ...pins, [lens]: false }));
      setOverlay(null);
    }
  }, [lens, narrowWithChain]);

  const sidebarDocked =
    !navigatorTemporary && (focusedReading || navigatorPinned);
  const companionDocked = !companionTemporary && companionPinned;
  const sidebarOverlay = navigatorTemporary && overlay === 'navigator';
  const companionOverlay = companionTemporary && overlay === 'companion';
  const sidebarOpen = sidebarDocked || sidebarOverlay;
  const companionGraphOpen = companionDocked || companionOverlay;
  const openSidebar = useCallback(() => {
    setFocusedReading(false);
    if (navigatorTemporary) setOverlay('navigator');
    else {
      setOverlay(null);
      setNavigatorPins((pins) =>
        pins[lens] === false ? { ...pins, [lens]: true } : pins,
      );
    }
  }, [lens, navigatorTemporary]);
  const toggleSidebar = useCallback(() => {
    if (focusedReading && !navigatorTemporary) {
      setFocusedReading(false);
      setNavigatorPins((pins) => ({ ...pins, [lens]: false }));
      return;
    }
    if (navigatorTemporary)
      setOverlay((current) => (current === 'navigator' ? null : 'navigator'));
    else {
      if (!sidebarOpen) setOverlay(null);
      setNavigatorPins((pins) => ({ ...pins, [lens]: !(pins[lens] ?? true) }));
    }
  }, [focusedReading, lens, navigatorTemporary, sidebarOpen]);
  const openCompanionGraph = useCallback(() => {
    if (companionTemporary) setOverlay('companion');
    else
      setCompanionPins((pins) =>
        (pins[lens] ?? lens === 'engineering')
          ? pins
          : { ...pins, [lens]: true },
      );
  }, [companionTemporary, lens]);
  const toggleCompanionGraph = useCallback(() => {
    if (companionTemporary)
      setOverlay((current) => (current === 'companion' ? null : 'companion'));
    else
      setCompanionPins((pins) => ({
        ...pins,
        [lens]: !(pins[lens] ?? lens === 'engineering'),
      }));
  }, [companionTemporary, lens]);
  const closeOverlay = useCallback(() => setOverlay(null), []);

  const navigatorReserve =
    MIN_STORY_WIDTH + (companionDocked ? MIN_COMPANION_WIDTH : 0);
  const navigatorTarget = sidebarOverlay
    ? `min(${navigatorWidth}px, calc(100cqw - 2rem))`
    : `clamp(${MIN_NAVIGATOR_WIDTH}px, ${navigatorWidth}px, calc(100cqw - ${navigatorReserve}px))`;
  const navigatorTrack = sidebarDocked ? navigatorTarget : '0px';
  const companionTarget = companionOverlay
    ? `min(${companionWidth}px, calc(100cqw - 2rem))`
    : `clamp(${MIN_COMPANION_WIDTH}px, ${companionWidth}px, min(${MAX_COMPANION_PERCENT}cqw, calc(100cqw - ${MIN_STORY_WIDTH}px - ${navigatorTrack})))`;
  const navigatorRef = usePaneWidth(sidebarOpen, navigatorTarget);
  const companionRef = usePaneWidth(companionGraphOpen, companionTarget);
  return {
    workspaceRef,
    focusedReading,
    toggleFocusedReading: () => {
      setOverlay(null);
      setFocusedReading((active) => !active);
    },
    navigatorPane: { ref: navigatorRef, track: navigatorTrack },
    companionPane: {
      ref: companionRef,
      track: companionDocked ? companionTarget : '0px',
    },
    sidebarDocked,
    sidebarOverlay,
    companionDocked,
    companionOverlay,
    closeOverlay,
    companionGraphOpen,
    toggleCompanionGraph,
    openCompanionGraph,
    navigatorWidth,
    setNavigatorWidth,
    companionWidth,
    setCompanionWidth,
    sidebarOpen,
    openSidebar,
    toggleSidebar,
  };
};
