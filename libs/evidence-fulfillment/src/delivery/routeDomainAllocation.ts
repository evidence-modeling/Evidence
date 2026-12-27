import type { DomainGraph } from '@evidence/model-core';
import type { RouteAllocationTopology } from './routeAllocationTopology.js';
import {
  childSegment,
  childShape,
  type RouteAddressWriter,
  type RouteLocation,
} from './routeAddressWriter.js';

export function allocateDomainRoutes(
  graph: DomainGraph,
  {
    hierarchies,
    anchoredEntries,
  }: Pick<RouteAllocationTopology, 'hierarchies' | 'anchoredEntries'>,
  {
    topLevel,
    participantRoutes,
    entitySegments,
    address,
  }: Pick<
    RouteAddressWriter,
    'topLevel' | 'participantRoutes' | 'entitySegments' | 'address'
  >,
): ReadonlyMap<string, RouteLocation> {
  const anchoredEntryAddresses = new Map<string, RouteLocation>();
  const domainEntityAddresses = new Map<string, RouteLocation>();
  // Allocate complete domain trees and their pre-contract entrances before walking channels.
  for (const { context, roots, parents } of hierarchies) {
    const childRefs = new Map<string, string[]>();
    for (const [child, candidates] of parents) {
      if (candidates.size !== 1) continue;
      const [parent] = candidates;
      const siblings = childRefs.get(parent) ?? [];
      siblings.push(child);
      childRefs.set(parent, siblings);
    }
    const pending = roots.map(({ id }) => {
      domainEntityAddresses.set(id, topLevel(id));
      return id;
    });
    for (const id of pending) {
      const parent = domainEntityAddresses.get(id)!;
      const participant = graph.getEntity(id);
      if (participant?.category !== 'participant') continue;
      participantRoutes(participant, context.id, parent);
      const anchored = anchoredEntries.get(id) ?? [];
      const children = childRefs.get(id) ?? [];
      const shapes = new Map(
        [...children, ...anchored].map((child) => [
          child,
          childShape(graph, id, child),
        ]),
      );
      const segments = entitySegments([...shapes.keys()], (key, child) =>
        childSegment(key, shapes.get(child)!),
      );
      const childAddress = (child: string) =>
        address(
          parent.itemPath + '/' + segments.segmentOf(child),
          child,
          shapes.get(child)!,
          parent,
        );
      for (const child of children) {
        domainEntityAddresses.set(child, childAddress(child));
        pending.push(child);
      }
      for (const entry of anchored)
        anchoredEntryAddresses.set(entry, childAddress(entry));
    }
  }
  return anchoredEntryAddresses;
}
