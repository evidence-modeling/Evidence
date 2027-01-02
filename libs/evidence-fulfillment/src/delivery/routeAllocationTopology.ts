import type { DomainGraph, DomainHierarchy } from '@evidence/model-core';
import type { ContextEntityAST, EvidenceEntityAST } from '@evidence/schema';

export interface RouteAllocationTopology {
  branches: ReturnType<DomainGraph['breachOutcomesOf']>;
  branchEntities: ReadonlySet<string>;
  handoffRefs: ReadonlySet<string>;
  confirmations: ReturnType<DomainGraph['fulfillmentConfirmations']>;
  isConfirmation(ref: string): boolean;
  ownedConfirmations(
    requestId: string,
    kind: 'exclusive_collection' | 'exclusive_singleton',
  ): readonly EvidenceEntityAST[];
  contexts: readonly ContextEntityAST[];
  hierarchies: readonly (DomainHierarchy & { context: ContextEntityAST })[];
  domainContextRefs: ReadonlySet<string>;
  entryIds: ReadonlySet<string>;
  anchoredEntries: ReadonlyMap<string, readonly string[]>;
  evidenceRoots: readonly EvidenceEntityAST[];
}

export function indexRouteAllocationTopology(
  graph: DomainGraph,
): RouteAllocationTopology {
  const branches = graph.fulfillmentDefinitions().flatMap(({ request }) =>
    graph.breachOutcomesOf(request.id).filter((branch) => {
      const dependent =
        branch.kind === 'compensation_pair'
          ? branch.compensation.request
          : branch.handoff;
      return (
        request.contextRef === dependent.contextRef &&
        request.contextRef !== undefined &&
        graph.rootContractOf(request.contextRef) !== undefined
      );
    }),
  );
  const branchEntities = new Set(branches.map(({ edge }) => edge.sourceRef));
  const handoffRefs = new Set(
    branches.flatMap((branch) =>
      branch.kind === 'terminal_escalation' ? [branch.handoff.id] : [],
    ),
  );
  const confirmations = graph.fulfillmentConfirmations();
  const confirmationById = new Map(
    confirmations.map((entry) => [entry.entity.id, entry]),
  );
  const ownedConfirmations = (
    requestId: string,
    kind: 'exclusive_collection' | 'exclusive_singleton',
  ) =>
    (graph.fulfillmentDefinition(requestId)?.confirmations ?? []).filter(
      ({ id }) => {
        const result = confirmationById.get(id);
        return (
          result?.topologyKind === kind &&
          result.incomingRequests[0]?.id === requestId
        );
      },
    );
  const contexts = graph
    .entities()
    .filter((entity) => entity.category === 'context')
    .sort((a, b) => a.key.localeCompare(b.key));
  const hierarchies = contexts
    .filter(({ kind }) => kind === 'domain')
    .map((context) => ({ context, ...graph.domainHierarchyOf(context) }));
  const domainContextRefs = new Set(
    hierarchies.map(({ context }) => context.id),
  );
  const preContractEntries = contexts
    .filter(({ kind }) => kind === 'pre_contract')
    .flatMap((context) =>
      graph
        .negotiationRounds(context.id)
        .filter(
          ({ evidence, predecessors }) =>
            !predecessors.length &&
            (context.rootRefs === undefined ||
              context.rootRefs.includes(evidence.id)),
        )
        .map(({ evidence }) => evidence),
    );
  const anchoredEntries = new Map<string, string[]>();
  for (const entry of preContractEntries) {
    const host = graph.channelEntryHost(entry.id);
    if (host === undefined) continue;
    const entries = anchoredEntries.get(host) ?? [];
    entries.push(entry.id);
    anchoredEntries.set(host, entries);
  }
  const evidenceRoots = graph
    .entities()
    .filter(
      (entity): entity is EvidenceEntityAST =>
        entity.category === 'evidence' &&
        !domainContextRefs.has(entity.contextRef ?? '') &&
        (entity.kind !== 'other_evidence' ||
          handoffRefs.has(entity.id) ||
          (!graph.isAutomaticExpiryRecord(entity.id) &&
            entity.attributes?.some((field) => field.valueType === 'id') ===
              true)),
    );
  return {
    branches,
    branchEntities,
    handoffRefs,
    confirmations,
    isConfirmation: (ref: string) => confirmationById.has(ref),
    ownedConfirmations,
    contexts,
    hierarchies,
    domainContextRefs,
    entryIds: new Set(preContractEntries.map(({ id }) => id)),
    anchoredEntries,
    evidenceRoots,
  };
}
