import type { ChainTarget } from '@evidence/desktop-contracts/chainDebug';

interface ChainDestination {
  method: string;
  path: string;
  contextRef: string;
  url?: string;
}

export function backendOf(target: ChainTarget, contextRef: string) {
  if (target.mode === 'stub') return null;
  const mapped = target.stubMap?.[contextRef];
  if (mapped === null) return null;
  return new URL(mapped ?? target.baseUrl).href.replace(/\/$/, '');
}

export function describeDestination(
  target: ChainTarget,
  contextLabel: (ref: string) => string,
  { method, contextRef, url, path }: ChainDestination,
) {
  const base = backendOf(target, contextRef);
  // Stub URLs are public navigation links, not the local transport destination.
  const address =
    base === null ? `内置 Stub ${path}` : (url ?? `${base}${path}`);
  return `${contextLabel(contextRef)} → ${method} ${address}`;
}
