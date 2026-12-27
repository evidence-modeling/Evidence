import type { Dispatch, SetStateAction } from 'react';
import type { DeliveryOpenTarget } from '../../model/contractBrowser';
import type { DeliveryConceptState } from './DeliverySheet';

type AcceptanceState = DeliveryConceptState['acceptance'];

export function initialDeliveryAcceptance(
  storyId?: string | null,
  routeId?: string,
): AcceptanceState {
  return {
    storyId: storyId ?? null,
    selection: { routeId: routeId ?? null },
    filter: 'all',
    mode: 'routes',
    cases: { filter: 'all' },
  };
}

export function selectDeliveryAcceptanceTarget(
  previous: AcceptanceState,
  storyId: string,
  target:
    | Pick<DeliveryOpenTarget, 'routeId' | 'stepRef' | 'caseId'>
    | undefined,
  source: 'initial-step' | 'external' | 'contract',
): AcceptanceState {
  const { routeId, stepRef, caseId } = target ?? {};
  return {
    ...previous,
    ...(source !== 'external' && { filter: 'all', mode: 'routes' }),
    storyId,
    selection: { routeId: routeId ?? null, stepRef },
    negativeId: caseId,
    compiledExpanded: true,
    cases: {
      filter: caseId
        ? 'negative'
        : source === 'contract' && stepRef
          ? 'positive'
          : 'all',
      ...(stepRef && {
        selection: { storyId, stepRef, ...(caseId && { caseId }) },
        locateSelection: true,
      }),
    },
  };
}

export interface DeliveryAcceptanceNavigation {
  state: AcceptanceState;
  selectStory: (storyId: string | null) => void;
  selectNegative: (
    id: string | undefined,
    source?: { sourceFlowId: string; sourceStepRef: string },
  ) => void;
  selectRoute: (
    routeId: string | null,
    stepRef?: string,
    focus?: boolean,
    storyId?: string | null,
  ) => void;
  clearStory: () => void;
  setFilter: (filter: AcceptanceState['filter']) => void;
  setMode: (mode: string) => void;
  setShowReads: (showReads: boolean) => void;
  setCompiledExpanded: (expanded: boolean) => void;
  setCases: (cases: AcceptanceState['cases']) => void;
}

export function deliveryAcceptanceControls(
  state: AcceptanceState,
  set: Dispatch<SetStateAction<AcceptanceState>>,
): DeliveryAcceptanceNavigation {
  const selectStory = (storyId: string | null) =>
    set((previous) => ({
      ...previous,
      ...initialDeliveryAcceptance(storyId),
      negativeId: undefined,
    }));
  const selectNegative = (
    id: string | undefined,
    source?: { sourceFlowId: string; sourceStepRef: string },
  ) =>
    set((previous) => ({
      ...previous,
      negativeId: id,
      ...(id &&
        source && {
          storyId: source.sourceFlowId,
          compiledExpanded: true,
          cases: {
            filter: 'negative',
            selection: {
              storyId: source.sourceFlowId,
              stepRef: source.sourceStepRef,
              caseId: id,
            },
            locateSelection: true,
          },
        }),
    }));
  const selectRoute = (
    routeId: string | null,
    stepRef?: string,
    focus?: boolean,
    storyId = state.storyId,
  ) =>
    set((previous) => ({
      ...previous,
      selection: { routeId, stepRef, focus },
      cases:
        storyId && stepRef
          ? { filter: 'all', selection: { storyId, stepRef } }
          : previous.cases,
    }));
  return {
    state,
    selectStory,
    selectNegative,
    selectRoute,
    clearStory: () => set((previous) => ({ ...previous, storyId: null })),
    setFilter: (filter: AcceptanceState['filter']) =>
      set((previous) => ({ ...previous, filter })),
    setMode: (mode: string) => set((previous) => ({ ...previous, mode })),
    setShowReads: (showReads: boolean) =>
      set((previous) => ({ ...previous, showReads })),
    setCompiledExpanded: (compiledExpanded: boolean) =>
      set((previous) => ({ ...previous, compiledExpanded })),
    setCases: (cases: AcceptanceState['cases']) =>
      set((previous) => ({ ...previous, cases })),
  };
}
