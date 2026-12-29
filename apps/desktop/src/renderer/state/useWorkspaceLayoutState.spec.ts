import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useWorkspaceLayoutState } from './useWorkspaceLayoutState';
import type { WorkbenchLens } from './useWorkbenchLens';

function resize(width: number) {
  act(() => {
    vi.stubGlobal('innerWidth', width);
    window.dispatchEvent(new Event('resize'));
  });
}
afterEach(() => vi.unstubAllGlobals());

describe('useWorkspaceLayoutState', () => {
  it('defaults to two business panes and keeps each lens’s explicit graph choice', () => {
    resize(1440);
    const { result, rerender } = renderHook(
      ({ lens }: { lens: WorkbenchLens }) => useWorkspaceLayoutState(lens),
      { initialProps: { lens: 'business' } },
    );
    expect(result.current.sidebarDocked).toBe(true);
    expect(result.current.companionGraphOpen).toBe(false);
    rerender({ lens: 'engineering' });
    expect(result.current.companionDocked).toBe(true);
    act(result.current.toggleCompanionGraph);
    expect(result.current.companionGraphOpen).toBe(false);
    rerender({ lens: 'business' });
    act(result.current.openCompanionGraph);
    expect(result.current.companionDocked).toBe(true);
    rerender({ lens: 'engineering' });
    expect(result.current.companionGraphOpen).toBe(false);
    rerender({ lens: 'business' });
    expect(result.current.companionDocked).toBe(true);
  });

  it('opens a narrow business graph temporarily without changing the docked layout', () => {
    resize(850);
    const { result } = renderHook(() => useWorkspaceLayoutState());
    act(result.current.openSidebar);
    expect(result.current.sidebarOverlay).toBe(true);
    act(result.current.openCompanionGraph);
    expect(result.current.companionOverlay).toBe(true);
    expect(result.current.sidebarOpen).toBe(false);
    act(result.current.closeOverlay);
    expect(result.current.companionGraphOpen).toBe(false);
    resize(1440);
    expect(result.current.sidebarDocked).toBe(true);
    expect(result.current.companionGraphOpen).toBe(false);
  });

  it.each([
    [1180, 640, 320],
    [1280, 740, 320],
    [1440, 840, 360],
    [1600, 933, 400],
    [1920, 1140, 480],
  ])(
    'keeps a readable story and a usable graph at %ipx',
    (width, story, graph) => {
      resize(width);
      const { result } = renderHook(() =>
        useWorkspaceLayoutState('engineering'),
      );
      expect(result.current.companionWidth).toBe(graph);
      expect(width - result.current.navigatorWidth - graph).toBe(story);
    },
  );
  it('releases the companion graph before navigation and restores pinned widths', () => {
    resize(1180);
    const { result } = renderHook(() => useWorkspaceLayoutState('engineering'));
    expect(result.current.companionDocked).toBe(true);
    expect(result.current.sidebarDocked).toBe(true);
    act(() => result.current.setCompanionWidth(390));
    resize(1179);
    expect(result.current.companionGraphOpen).toBe(false);
    expect(result.current.sidebarDocked).toBe(true);
    act(result.current.openCompanionGraph);
    expect(result.current.companionOverlay).toBe(true);
    resize(900);
    expect(result.current.sidebarOpen).toBe(false);
    expect(result.current.companionOverlay).toBe(true);
    act(result.current.openSidebar);
    expect(result.current.sidebarOverlay).toBe(true);
    act(result.current.openCompanionGraph);
    expect(result.current.companionOverlay).toBe(true);
    expect(result.current.sidebarOpen).toBe(false);
    act(result.current.closeOverlay);
    expect(result.current.companionGraphOpen).toBe(false);
    resize(1180);
    expect(result.current.companionDocked).toBe(true);
    expect(result.current.companionWidth).toBe(390);
    expect(result.current.sidebarDocked).toBe(true);
  });

  it('temporarily narrows the navigator without losing custom widths or reopening a hidden graph', () => {
    resize(1440);
    const { result } = renderHook(() => useWorkspaceLayoutState('engineering'));
    act(() => result.current.setNavigatorWidth(342));
    act(result.current.toggleCompanionGraph);
    act(result.current.toggleFocusedReading);
    expect(result.current.navigatorWidth).toBeLessThan(342);
    expect(result.current.companionGraphOpen).toBe(false);
    act(result.current.openSidebar);
    expect(result.current.focusedReading).toBe(false);
    expect(result.current.navigatorWidth).toBe(342);
    expect(result.current.companionGraphOpen).toBe(false);
  });

  it('keeps an explicitly closed pane closed after narrow layout', () => {
    resize(1440);
    const { result } = renderHook(() => useWorkspaceLayoutState('engineering'));
    act(result.current.toggleCompanionGraph);
    resize(390);
    act(result.current.openCompanionGraph);
    expect(result.current.companionOverlay).toBe(true);
    resize(1440);
    expect(result.current.companionGraphOpen).toBe(false);
  });

  it('keeps a debug-triggered navigator collapse in engineering only', () => {
    resize(1360);
    const { result, rerender } = renderHook(
      ({ lens, chain }: { lens: WorkbenchLens; chain: boolean }) =>
        useWorkspaceLayoutState(lens, chain),
      { initialProps: { lens: 'engineering', chain: false } },
    );
    rerender({ lens: 'engineering', chain: true });
    expect(result.current.sidebarOpen).toBe(true);
    resize(1359);
    expect(result.current.sidebarOpen).toBe(false);
    rerender({ lens: 'engineering', chain: false });
    expect(result.current.sidebarOpen).toBe(false);
    rerender({ lens: 'business', chain: false });
    expect(result.current.sidebarOpen).toBe(true);
    rerender({ lens: 'engineering', chain: false });
    act(result.current.openSidebar);
    expect(result.current.sidebarOpen).toBe(true);
  });
});
