import { useCallback, useRef, type UIEvent } from 'react';
import {
  captureConceptPosition,
  restoreConceptPosition,
} from '../../model/conceptNavigation';
import type { DeliverySheetProps, DeliveryTab } from './DeliverySheet';

type ScrollView = DeliveryTab | 'check';

export function useDeliverySheetScroll({
  open,
  view,
  current,
  tab,
  restorePosition,
}: {
  open: boolean;
  view: ScrollView;
  current: boolean;
  tab: DeliveryTab;
  restorePosition: DeliverySheetProps['restoreConceptState'];
}) {
  const restorePositionHandled = useRef<number>(undefined);
  const scrollRoot = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef<Partial<Record<ScrollView, number>>>({});
  const attachScrollRoot = useCallback(
    (node: HTMLDivElement | null) => {
      scrollRoot.current = node;
      if (!node || !open) return;
      node.scrollTop = scrollPositions.current[view] ?? 0;
      if (
        node.parentElement &&
        current &&
        restorePosition &&
        restorePosition.state.tab === tab &&
        restorePositionHandled.current !== restorePosition.requestId
      ) {
        restorePositionHandled.current = restorePosition.requestId;
        restoreConceptPosition(
          node.parentElement,
          restorePosition.state.position,
        );
        // A ref can reattach before the restored scroll event is dispatched.
        scrollPositions.current[view] = node.scrollTop;
      }
    },
    [open, view, current, tab, restorePosition],
  );
  const resetPosition = useCallback((target: ScrollView) => {
    scrollPositions.current[target] = 0;
  }, []);
  const resetVisiblePosition = useCallback(() => {
    if (scrollRoot.current) scrollRoot.current.scrollTop = 0;
  }, []);
  const resetPositions = useCallback(() => {
    scrollPositions.current = {};
    resetVisiblePosition();
  }, [resetVisiblePosition]);
  const capturePosition = (focusKey: string) =>
    captureConceptPosition(scrollRoot.current?.parentElement ?? null, focusKey);
  const rememberPosition = (event: UIEvent<HTMLDivElement>) => {
    scrollPositions.current[view] = event.currentTarget.scrollTop;
  };
  return {
    attachScrollRoot,
    rememberPosition,
    capturePosition,
    resetPosition,
    resetVisiblePosition,
    resetPositions,
  };
}
