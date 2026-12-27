import type { DomainGraph } from '@evidence/model-core';
import { rawSegmentOf } from './segments.js';
import {
  childSegment,
  childShape,
  type RouteAddressWriter,
  type RouteLocation,
} from './routeAddressWriter.js';

export function allocateNegotiationRoutes(
  graph: DomainGraph,
  contextId: string,
  entryIds: ReadonlySet<string>,
  anchoredEntryAddresses: ReadonlyMap<string, RouteLocation>,
  {
    add,
    reads,
    contextualRead,
    address,
    entitySegments,
    topLevel,
    downstreamOf,
    rootSegment,
  }: Pick<
    RouteAddressWriter,
    | 'add'
    | 'reads'
    | 'contextualRead'
    | 'address'
    | 'entitySegments'
    | 'topLevel'
    | 'downstreamOf'
    | 'rootSegment'
  >,
) {
  const rounds = graph.negotiationRounds(contextId);
  const downstreams = new Map<string, RouteLocation>();
  const responseSegments = new Map(
    rounds.map(({ evidence, responses }) => [
      evidence.id,
      entitySegments(
        responses.map(({ id }) => id),
        (key, id) => childSegment(key, childShape(graph, evidence.id, id)),
      ),
    ]),
  );
  for (const { evidence, predecessors, signingContracts } of rounds) {
    const primary = topLevel(evidence.id);
    const anchored = anchoredEntryAddresses.get(evidence.id);
    const purpose = evidence.kind === 'rfp' ? 'open' : 'propose';
    const entrances = predecessors.length
      ? predecessors.flatMap((basis) => {
          const parent = downstreams.get(basis.id);
          if (!parent) return [];
          return [
            {
              basis,
              location: address(
                parent.itemPath +
                  '/' +
                  responseSegments.get(basis.id)!.segmentOf(evidence.id),
                evidence.id,
                childShape(graph, basis.id, evidence.id),
                parent,
              ),
            },
          ];
        })
      : entryIds.has(evidence.id)
        ? [{ basis: undefined, location: anchored ?? primary }]
        : [];
    if (!entrances.length) continue;
    const [first] = entrances;
    downstreams.set(
      evidence.id,
      entrances.length === 1
        ? downstreamOf(evidence.id, first!.location)
        : primary,
    );
    for (const { basis, location } of entrances) {
      add(
        evidence.id,
        contextId,
        location,
        purpose,
        basis
          ? '提交' + evidence.label + '，回应' + basis.label
          : '发起' + evidence.label,
        {
          channelBasisRef: basis?.id,
          subjectInputs:
            !basis && !anchored
              ? graph.channelSubjectInputs(evidence.id)
              : undefined,
        },
        basis && predecessors.length > 1
          ? {
              identity: purpose + '-from-' + basis.id,
              name: purpose + '-from-' + basis.key,
            }
          : undefined,
        primary,
      );
      if (
        anchored ||
        (basis && (location.shape === 'singleton' || entrances.length > 1))
      )
        contextualRead(contextId, location, primary);
    }
    reads(
      evidence.id,
      contextId,
      primary,
      {},
      first!.basis && entrances.length === 1 ? first!.location : primary,
    );
    const contracts = signingContracts.filter(
      (contract) =>
        graph.rootContractOf(contract.contextRef!)?.id === contract.id,
    );
    const downstream = downstreams.get(evidence.id)!;
    const shapes = new Map(
      contracts.map(({ id }) => [id, childShape(graph, evidence.id, id)]),
    );
    const signSegments = entitySegments(
      contracts.map(({ id }) => id),
      (key, id) =>
        downstream.shape === 'singleton' &&
        (!first!.basis ||
          downstreams.get(first!.basis.id)?.shape === 'singleton') &&
        shapes.get(id) === 'singleton'
          ? rawSegmentOf(key)
          : rootSegment(id),
    );
    for (const contract of contracts) {
      const contractAddress = topLevel(contract.id);
      const sign = address(
        downstream.itemPath + '/' + signSegments.segmentOf(contract.id),
        contract.id,
        shapes.get(contract.id)!,
        downstream,
      );
      // The channel owns the command; its result is a canonical contract resource.
      add(
        contract.id,
        contextId,
        sign,
        'sign',
        '接受' + evidence.label + '并签署' + contract.label,
        { contractRef: contract.id, channelBasisRef: evidence.id },
        {
          identity: 'sign-from-' + evidence.id,
          name: 'sign-from-' + evidence.key,
        },
        contractAddress,
      );
      contextualRead(contextId, sign, contractAddress, {
        contractRef: contract.id,
      });
    }
  }
}
