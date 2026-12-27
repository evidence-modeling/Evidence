import type { DomainGraph } from '@evidence/model-core';
import type { DeliveryBreachBranch } from './routeAddressing.js';
import type { RouteAllocationTopology } from './routeAllocationTopology.js';
import {
  childSegment,
  childShape,
  type RouteAddressWriter,
  type RouteLocation,
} from './routeAddressWriter.js';
import {
  createSegmentAllocator,
  pluralSegmentOf,
  rawSegmentOf,
} from './segments.js';

type BreachBranches = RouteAllocationTopology['branches'];

type RequestAddress = {
  entrance: RouteLocation;
  root: RouteLocation;
  contractRef: string;
  appendSegments: ReturnType<typeof createSegmentAllocator>;
};

export function createFulfillmentRouteAllocation(
  graph: DomainGraph,
  {
    branches,
    branchEntities,
    confirmations,
    isConfirmation,
    ownedConfirmations,
  }: Pick<
    RouteAllocationTopology,
    | 'branches'
    | 'branchEntities'
    | 'confirmations'
    | 'isConfirmation'
    | 'ownedConfirmations'
  >,
  {
    add,
    reads,
    contextualRead,
    address,
    entitySegments,
    topLevel,
    downstreamOf,
    keyOf,
  }: Pick<
    RouteAddressWriter,
    | 'add'
    | 'reads'
    | 'contextualRead'
    | 'address'
    | 'entitySegments'
    | 'topLevel'
    | 'downstreamOf'
    | 'keyOf'
  >,
) {
  const confirmationSegments = entitySegments(
    confirmations.map(({ entity }) => entity.id),
    pluralSegmentOf,
  );
  const requestAddresses = new Map<string, RequestAddress>();

  function allocateContractRoutes(contextId: string) {
    const contract = graph.rootContractOf(contextId);
    if (contract === undefined) return;
    const root = topLevel(contract.id);
    const contractRefs = { contractRef: contract.id };
    add(
      contract.id,
      contextId,
      root,
      'sign',
      '签署' + contract.label + '，双方权责自此成立',
      contractRefs,
    );
    reads(contract.id, contextId, root, contractRefs);
    const pairs = graph
      .fulfillmentPairs()
      .filter((pair) => pair.request.contextRef === contextId);
    const shapes = new Map(
      pairs.map(({ request }) => [
        request.id,
        childShape(graph, contract.id, request.id),
      ]),
    );
    const appended = pairs
      .filter(
        ({ request }) =>
          shapes.get(request.id) === 'singleton' &&
          !branchEntities.has(request.id),
      )
      .flatMap(({ request }) =>
        ownedConfirmations(request.id, 'exclusive_collection'),
      );
    const segments = entitySegments(
      [
        ...pairs.map(({ request }) => request.id),
        ...appended.map(({ id }) => id),
      ],
      (key, id) =>
        isConfirmation(id)
          ? confirmationSegments.segmentOf(id)
          : childSegment(key, shapes.get(id)!),
      ['confirmations', 'handoffs'],
    );
    for (const pair of pairs) {
      const shape = shapes.get(pair.request.id)!;
      const entrance = address(
        root.itemPath + '/' + segments.segmentOf(pair.request.id),
        pair.request.id,
        shape,
        root,
      );
      requestAddresses.set(pair.request.id, {
        entrance,
        root,
        contractRef: contract.id,
        appendSegments: segments,
      });
      const refs = { ...contractRefs, requestRef: pair.request.id };
      const primary = topLevel(pair.request.id);
      if (!branchEntities.has(pair.request.id))
        add(
          pair.request.id,
          contextId,
          entrance,
          'request',
          '发起' + pair.request.label + '，开启一个有截止时间的履约窗口',
          refs,
          undefined,
          primary,
        );
      reads(pair.request.id, contextId, primary, refs, entrance, 'ledger');
      if (shape === 'singleton' && !branchEntities.has(pair.request.id))
        contextualRead(contextId, entrance, primary, refs);
    }
  }

  function allocateBreachRoutes() {
    // A branch creates an instance under the breached request. Reads and result
    // writes use the canonical resource, so depth and additional causes do not
    // duplicate whole subtrees or move an existing resource.
    const siblingsByParent = new Map<string, BreachBranches[number][]>();
    const namespace = (branch: BreachBranches[number]) =>
      `${branch.kind}\0${branch.edge.targetRef}`;
    for (const branch of branches) {
      const key = namespace(branch);
      const siblings = siblingsByParent.get(key) ?? [];
      siblings.push(branch);
      siblingsByParent.set(key, siblings);
    }
    const branchSegments = new Map<string, string>();
    for (const siblings of siblingsByParent.values()) {
      const segments = createSegmentAllocator(
        siblings.map(({ edge }) => ({
          id: edge.id,
          base: rawSegmentOf(keyOf(edge.sourceRef)),
          seed: edge.id,
        })),
      );
      for (const { edge } of siblings)
        branchSegments.set(edge.id, segments.segmentOf(edge.id));
    }
    for (const branch of [...branches].sort((a, b) =>
      a.edge.id.localeCompare(b.edge.id),
    )) {
      const { edge } = branch;
      const parent = requestAddresses.get(edge.targetRef);
      const compensation = branch.kind === 'compensation_pair';
      const dependent = compensation
        ? branch.compensation.request
        : branch.handoff;
      const owner = dependent.contextRef;
      const segment = branchSegments.get(edge.id);
      if (parent === undefined || owner === undefined || segment === undefined)
        continue;
      const refs = {
        contractRef: parent.contractRef,
        ...(compensation ? { requestRef: dependent.id } : {}),
      };
      const primary = topLevel(dependent.id);
      const shape =
        compensation && edge.sourceCardinality === undefined
          ? requestAddresses.get(dependent.id)?.entrance.shape
          : childShape(graph, edge.targetRef, dependent.id);
      if (shape === undefined) continue;
      const upstream = downstreamOf(edge.targetRef, parent.entrance);
      const entrance = address(
        upstream.itemPath +
          (compensation ? '/compensations/' : '/handoffs/') +
          segment,
        dependent.id,
        shape,
        upstream,
      );
      const breachBranch: DeliveryBreachBranch = {
        relationshipRef: edge.id,
        breachedRequestRef: edge.targetRef,
        ...(edge.breachRuleRef && { breachRuleRef: edge.breachRuleRef }),
        ...(edge.notes === undefined ? {} : { condition: edge.notes }),
        ...(branch.kind === 'terminal_escalation'
          ? { kind: 'escalation', remedyKind: branch.remedyKind }
          : { kind: 'breach_compensation' }),
      };
      add(
        dependent.id,
        owner,
        entrance,
        compensation ? 'compensate' : 'escalate',
        compensation
          ? '发起' + dependent.label
          : '登记移交记录：' + dependent.label,
        refs,
        `branch-${edge.id}`,
        primary,
        breachBranch,
      );
      contextualRead(owner, entrance, primary, refs, breachBranch);
    }
  }

  function allocateConfirmationRoutes() {
    for (const { entity, incomingRequests, topologyKind } of confirmations) {
      const { id, contextRef, label } = entity;
      if (contextRef === undefined) continue;
      const contract = graph.rootContractOf(contextRef);
      if (contract === undefined) continue;
      const refs = { confirmationRef: id };
      const segment = confirmationSegments.segmentOf(id);
      const root = topLevel(contract.id);
      const primary = topLevel(id);
      const ownedRefs = { ...refs, contractRef: contract.id };
      const request = incomingRequests[0];
      if (topologyKind === 'shared') {
        const requestRefs = [...incomingRequests]
          .sort((a, b) => a.key.localeCompare(b.key))
          .map(({ id }) => id);
        add(id, contextRef, primary, 'read', '读取资源详情', ownedRefs);
        const entrance = address(
          root.itemPath + '/confirmations/' + segment,
          id,
          'collection',
          root,
        );
        add(
          id,
          contextRef,
          entrance,
          'confirm',
          '登记' + label,
          {
            ...ownedRefs,
            requestRefs,
          },
          undefined,
          primary,
        );
        for (const request of incomingRequests) {
          const parent = requestAddresses.get(request.id);
          if (parent === undefined || request.contextRef === undefined)
            continue;
          const owner = branchEntities.has(request.id)
            ? topLevel(request.id)
            : parent.entrance;
          const reverse = address(
            owner.itemPath + '/' + segment,
            id,
            'collection',
            owner,
          );
          add(
            id,
            request.contextRef,
            reverse,
            'read',
            '追溯关联确认凭证',
            {
              ...refs,
              contractRef: parent.contractRef,
              requestRef: request.id,
            },
            {
              identity: 'list-from-' + request.id,
              name: 'list-from-' + request.key,
            },
            primary,
          );
        }
        continue;
      }
      const parent =
        request === undefined ? undefined : requestAddresses.get(request.id);
      const exclusiveRefs =
        parent === undefined
          ? ownedRefs
          : { ...ownedRefs, requestRef: request!.id };
      add(id, contextRef, primary, 'read', '读取资源详情', exclusiveRefs);
      if (parent === undefined) continue;
      const append = topologyKind === 'exclusive_collection';
      const owner =
        append &&
        parent.entrance.shape === 'singleton' &&
        !branchEntities.has(request!.id)
          ? parent.root
          : downstreamOf(request!.id, parent.entrance);
      let action = append ? segment : 'confirmation';
      if (append && owner === parent.root)
        action = parent.appendSegments.segmentOf(id);
      if (!append) {
        const siblings = ownedConfirmations(request!.id, 'exclusive_singleton');
        if (siblings.length > 1)
          action +=
            '/' + entitySegments(siblings.map(({ id }) => id)).segmentOf(id);
      }
      const entrance = address(
        owner.itemPath + '/' + action,
        id,
        append ? 'collection' : 'singleton',
        owner,
      );
      add(
        id,
        contextRef,
        entrance,
        'confirm',
        '登记' + label,
        exclusiveRefs,
        undefined,
        primary,
      );
      if (append)
        add(
          id,
          contextRef,
          entrance,
          'read',
          '读取资源集合',
          exclusiveRefs,
          'list',
          primary,
        );
      else contextualRead(contextRef, entrance, primary, exclusiveRefs);
    }
  }

  return {
    allocateContractRoutes,
    allocateBreachRoutes,
    allocateConfirmationRoutes,
  };
}
