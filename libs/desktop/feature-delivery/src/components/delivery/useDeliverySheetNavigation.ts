import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { EditorClient } from '@evidence/model-session/view';
import type { DomainModelDocument } from '@evidence/schema';
import type {
  ContractBrowseMode,
  ContractBrowseView,
  DeliveryOpenTarget,
} from '../../model/contractBrowser';
import type { DeliveryConceptLookup } from '../../model/conceptNavigation';
import type { DeliverySheetProps, DeliveryTab } from './DeliverySheet';
import { useDeliverySheetScroll } from './useDeliverySheetScroll';
import {
  deliveryAcceptanceControls,
  initialDeliveryAcceptance,
  selectDeliveryAcceptanceTarget,
} from './deliverySheetAcceptanceSelection';
import {
  resolveDeliveryEntryStep,
  resolveDeliveryContractTarget,
} from './deliverySheetContractTargets';

function initialContractViews(
  mode: ContractBrowseMode,
  storyId?: string | null,
  readStoryId?: string,
  routeId?: string,
): Partial<Record<ContractBrowseMode, ContractBrowseView>> {
  return {
    stories: {
      storyId: mode === 'stories' ? (storyId ?? undefined) : undefined,
    },
    routes: {
      storyId: readStoryId,
      selection: routeId ? { routeId } : undefined,
    },
  };
}

type NavigationProps = Pick<
  DeliverySheetProps,
  | 'open'
  | 'tab'
  | 'onTabChange'
  | 'onViewConcept'
  | 'onCaptureConceptState'
  | 'restoreConceptState'
  | 'preserveSelectionOnOpen'
  | 'openTarget'
  | 'checkRequest'
  | 'initialStoryId'
  | 'initialStepRef'
  | 'initialRouteId'
  | 'preflightInitiallyExpanded'
> & {
  current: boolean;
  allowLocation: boolean;
  model?: DomainModelDocument;
  session?: EditorClient;
};

export function useDeliverySheetNavigation({
  open,
  tab,
  onTabChange,
  onViewConcept,
  onCaptureConceptState,
  restoreConceptState,
  preserveSelectionOnOpen,
  openTarget,
  checkRequest,
  initialStoryId,
  initialStepRef,
  initialRouteId,
  preflightInitiallyExpanded,
  current,
  allowLocation,
  model,
  session,
}: NavigationProps) {
  const [acceptance, setAcceptance] = useState(() =>
    initialDeliveryAcceptance(initialStoryId, initialRouteId),
  );
  const initialReadId = model?.readStories.find(
    (s) => s.id === initialStoryId,
  )?.id;
  const defaultMode: ContractBrowseMode =
    !initialRouteId &&
    (initialReadId || model?.stories.some(({ id }) => id === initialStoryId))
      ? 'stories'
      : 'routes';
  const [contractMode, setContractMode] =
    useState<ContractBrowseMode>(defaultMode);
  const [contractViews, setContractViews] = useState(() =>
    initialContractViews(
      defaultMode,
      initialStoryId,
      initialReadId,
      initialRouteId,
    ),
  );
  const contractPositions = useRef<Partial<Record<ContractBrowseMode, number>>>(
    {},
  );
  const setContractView = (value: ContractBrowseView) =>
    setContractViews((previous) => ({ ...previous, [contractMode]: value }));
  const [checksExpanded, setChecksExpanded] = useState(
    preflightInitiallyExpanded ?? false,
  );
  const checkButton = useRef<HTMLButtonElement>(null);
  const attachCheckButton = useCallback(
    (node: HTMLButtonElement | null) => {
      checkButton.current = node;
      if (
        node &&
        checksExpanded &&
        !node
          .closest('[data-workbench-delivery]')
          ?.contains(document.activeElement)
      )
        node.focus({ preventScroll: true });
    },
    [checksExpanded],
  );
  const checkHandled = useRef<number>(undefined);
  const entryHandled = useRef<{
    open: boolean;
    check: number | undefined;
    target: DeliveryOpenTarget | undefined;
  }>(undefined);
  const targetHandled = useRef<typeof openTarget>(undefined);
  const restoreHandled = useRef<number>(undefined);
  const [restorePosition, setRestorePosition] =
    useState<typeof restoreConceptState>();
  const [diffExpanded, setDiffExpanded] = useState<string[]>([]);
  const previousSession = useRef(session);
  const opened = useRef(false);
  const {
    attachScrollRoot,
    rememberPosition,
    capturePosition,
    resetPosition,
    resetPositions,
    resetVisiblePosition,
  } = useDeliverySheetScroll({
    open,
    view: checksExpanded ? 'check' : tab,
    current,
    tab,
    restorePosition,
  });
  useLayoutEffect(() => {
    // The editor mounts the sheet before the user has selected a story.
    // Seed both browsers on the first open, then preserve their independent state.
    if (previousSession.current === session && (!open || opened.current))
      return;
    opened.current = open;
    previousSession.current = session;
    entryHandled.current = undefined;
    setAcceptance(initialDeliveryAcceptance(initialStoryId, initialRouteId));
    setContractMode(defaultMode);
    setContractViews(
      initialContractViews(
        defaultMode,
        initialStoryId,
        initialReadId,
        initialRouteId,
      ),
    );
    contractPositions.current = {};
    resetPositions();
    setChecksExpanded(preflightInitiallyExpanded ?? false);
    setDiffExpanded([]);
    setRestorePosition(undefined);
  }, [
    open,
    session,
    initialStoryId,
    initialRouteId,
    initialReadId,
    defaultMode,
    preflightInitiallyExpanded,
    resetPositions,
  ]);
  useEffect(() => {
    if (
      !open ||
      checkRequest === undefined ||
      checkRequest === 0 ||
      checkHandled.current === checkRequest
    )
      return;
    checkHandled.current = checkRequest;
    setChecksExpanded(true);
    resetVisiblePosition();
    checkButton.current?.focus({ preventScroll: true });
  }, [open, checkRequest, resetVisiblePosition]);
  useLayoutEffect(() => {
    const lastEntry = entryHandled.current;
    const checksRequested = !!checkRequest && checkRequest !== lastEntry?.check;
    const workspaceRequested =
      openTarget &&
      Object.keys(openTarget).length === 0 &&
      openTarget !== lastEntry?.target;
    entryHandled.current = { open, check: checkRequest, target: openTarget };
    const explicitTarget =
      openTarget &&
      Object.keys(openTarget).length > 0 &&
      openTarget !== targetHandled.current;
    const restoredTarget =
      restoreConceptState &&
      restoreHandled.current !== restoreConceptState.requestId;
    if (
      open &&
      !preserveSelectionOnOpen &&
      !restoredTarget &&
      !explicitTarget &&
      (checksRequested || workspaceRequested || !lastEntry?.open) &&
      initialStoryId &&
      initialStepRef
    ) {
      const entry = resolveDeliveryEntryStep(
        model,
        initialStoryId,
        initialStepRef,
        initialRouteId,
      );
      if (!entry) return;
      const { target, mode } = entry;
      setAcceptance((previous) =>
        selectDeliveryAcceptanceTarget(
          previous,
          initialStoryId,
          target,
          'initial-step',
        ),
      );
      setContractMode(mode);
      setContractViews((previous) => ({
        ...previous,
        [mode]: {
          storyId: initialStoryId,
          selection: target,
          requested: true,
          focus: !checksRequested,
        },
      }));
      contractPositions.current[mode] = 0;
      resetPosition('openapi');
      resetPosition('bruno');
    }
  }, [
    open,
    openTarget,
    checkRequest,
    initialStoryId,
    initialStepRef,
    initialRouteId,
    model,
    preserveSelectionOnOpen,
    restoreConceptState,
    resetPosition,
  ]);
  useLayoutEffect(() => {
    if (!open) return;
    if (
      restoreConceptState &&
      restoreHandled.current !== restoreConceptState.requestId
    ) {
      restoreHandled.current = restoreConceptState.requestId;
      targetHandled.current = openTarget;
      const { state } = restoreConceptState;
      setContractMode(state.mode);
      setContractViews(state.views);
      contractPositions.current = { ...state.listPositions };
      setChecksExpanded(state.checksExpanded);
      setAcceptance(state.acceptance);
      if (state.tab !== tab) onTabChange(state.tab);
      setRestorePosition(restoreConceptState);
      return;
    }
    if (
      !openTarget ||
      targetHandled.current === openTarget ||
      (openTarget.requestId !== undefined &&
        targetHandled.current?.requestId === openTarget.requestId)
    )
      return;
    targetHandled.current = openTarget;
    setRestorePosition(undefined);
    setChecksExpanded(false);
    if (tab === 'bruno' && openTarget.storyId) {
      const { storyId } = openTarget;
      setAcceptance((previous) =>
        selectDeliveryAcceptanceTarget(
          previous,
          storyId,
          openTarget,
          'external',
        ),
      );
      resetPosition('bruno');
      resetVisiblePosition();
      return;
    }
    const resolved = resolveDeliveryContractTarget(model, openTarget);
    if (resolved) {
      const { mode, view } = resolved;
      setContractMode(mode);
      setContractViews((previous) => ({ ...previous, [mode]: view }));
      contractPositions.current[mode] = 0;
      resetPosition('openapi');
      if (tab === 'openapi') resetVisiblePosition();
    }
  }, [
    open,
    openTarget,
    tab,
    model,
    onTabChange,
    restoreConceptState,
    resetPosition,
    resetVisiblePosition,
  ]);
  const viewConcept =
    allowLocation && onViewConcept
      ? (focusKey: string, ...args: Parameters<DeliveryConceptLookup>) => {
          onCaptureConceptState?.({
            tab,
            mode: contractMode,
            views: contractViews,
            listPositions: { ...contractPositions.current },
            position: capturePosition(focusKey),
            checksExpanded,
            acceptance: {
              storyId: acceptance.storyId,
              selection: { ...acceptance.selection, focus: false },
              negativeId: acceptance.negativeId,
              filter: acceptance.filter,
              mode: acceptance.mode,
              showReads: acceptance.showReads,
              compiledExpanded: acceptance.compiledExpanded,
              cases: acceptance.cases,
            },
          });
          onViewConcept(...args);
        }
      : undefined;
  const openArtifact = (key: DeliveryTab) => {
    setChecksExpanded(false);
    onTabChange(key);
  };
  const browse = (mode: ContractBrowseMode, target: DeliveryOpenTarget) => {
    setContractMode(mode);
    setContractViews((previous) => ({
      ...previous,
      [mode]: {
        storyId: target.storyId,
        selection:
          target.caseId || target.routeId !== undefined ? target : undefined,
      },
    }));
    contractPositions.current[mode] = 0;
  };
  const changeTab = (key: string) => {
    if (key !== 'openapi' && key !== 'diff' && key !== 'bruno') return;
    setAcceptance((previous) =>
      previous.selection.focus
        ? {
            ...previous,
            selection: { ...previous.selection, focus: false },
          }
        : previous,
    );
    openArtifact(key);
  };
  const openPreflightAcceptance = (storyId: string) => {
    setAcceptance((previous) => ({
      ...previous,
      ...initialDeliveryAcceptance(storyId),
      negativeId: undefined,
      compiledExpanded: true,
    }));
    resetPosition('bruno');
    resetVisiblePosition();
    openArtifact('bruno');
  };
  const openContractAcceptance = (
    storyId: string,
    target?: DeliveryOpenTarget,
  ) => {
    setAcceptance((previous) =>
      selectDeliveryAcceptanceTarget(previous, storyId, target, 'contract'),
    );
    openArtifact('bruno');
  };
  return {
    acceptance: deliveryAcceptanceControls(acceptance, setAcceptance),
    contract: {
      mode: contractMode,
      onMode: setContractMode,
      view: contractViews[contractMode] ?? {},
      onView: setContractView,
      onNavigate: browse,
      listPositions: contractPositions.current,
    },
    checks: {
      expanded: checksExpanded,
      onExpandedChange: setChecksExpanded,
      triggerRef: attachCheckButton,
    },
    diff: { expanded: diffExpanded, onExpandedChange: setDiffExpanded },
    scroll: { attachScrollRoot, rememberPosition },
    changeTab,
    openArtifact,
    openPreflightAcceptance,
    openContractAcceptance,
    viewConcept,
  };
}
