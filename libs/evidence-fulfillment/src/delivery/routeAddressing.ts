import type { ProblemStatus } from '@evidence/delivery-contracts';
import type { DomainModelDocument, TerminalRemedyKind } from '@evidence/schema';
import {
  createDomainGraph,
  type ChannelSubjectInput,
} from '@evidence/model-core';
import { createRouteAddressWriter } from './routeAddressWriter.js';
import { indexRouteAllocationTopology } from './routeAllocationTopology.js';
import { allocateDomainRoutes } from './routeDomainAllocation.js';
import { createFulfillmentRouteAllocation } from './routeFulfillmentAllocation.js';
import { allocateNegotiationRoutes } from './routeNegotiationAllocation.js';

export { childShape } from './routeAddressWriter.js';

export type DeliveryRouteMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/** The business operation a route carries. */
export type DeliveryRoutePurpose =
  | 'create'
  | 'update'
  | 'replace'
  | 'delete'
  | 'sign'
  | 'read'
  | 'request'
  | 'confirm'
  | 'open'
  | 'propose'
  | 'compensate'
  | 'escalate';

/** The edge is a decision branch, not an executable condition or transport. */
export type DeliveryBreachBranch = {
  relationshipRef: string;
  breachedRequestRef: string;
  breachRuleRef?: string;
  condition?: string;
} & (
  | { kind: 'breach_compensation' }
  | { kind: 'escalation'; remedyKind: TerminalRemedyKind }
);

export interface RouteUniquenessScope {
  /** Parent instance types, in creation-path parameter order. An empty list is a global slot. */
  parentEntityRefs: readonly string[];
  entityRef: string;
  conflictStatus: ProblemStatus<'state.conflict'>;
  conflictCode: 'state.conflict';
}

export interface RouteAddress {
  id: string;
  /** Stable business naming input; never used to resolve a reference. */
  namingId: string;
  entityKey: string;
  operationId: string;
  method: DeliveryRouteMethod;
  path: string;
  purpose: DeliveryRoutePurpose;
  breachBranch?: DeliveryBreachBranch;
  /** The selected predecessor for a channel response or signing command. */
  channelBasisRef?: string;
  /** Domain participant instance identifiers submitted with a top-level channel entry. */
  subjectInputs?: readonly ChannelSubjectInput[];
  /** Business context that owns this operation. */
  contextRef: string;
  /** Evidence or domain object the route acts on. */
  entityRef: string;
  contractRef: string | null;
  requestRef: string | null;
  /** Request types whose instance IDs a shared creation accepts. */
  requestRefs?: readonly string[];
  confirmationRef: string | null;
  summary: string;
  accepted: boolean;
  /** Creation cardinality for POST; address shape for GET. */
  shape: 'singleton' | 'collection';
  /** Atomic uniqueness of a singleton creation; absent for reads and append collections. */
  uniquenessScope?: RouteUniquenessScope;
  /** Model entity IDs of causal parents to persist with this write. */
  lineageRefs: readonly string[];
  /** Evidence parents whose business times must not follow this write. */
  causalPredecessors: readonly string[];
  /** A collection read returns HAL summaries rather than one entity. */
  responseShape: 'item' | 'collection';
  /** HAL embedding name for collection responses. */
  collectionRel?: string;
  /** Path variables retain their modeled identity for acceptance captures. */
  parameterEntityRefs: Readonly<Record<string, string>>;
  itemPath: string;
}

/** Business addresses are independent of the Context that deploys them. */
export const buildRouteAddresses = (
  document: DomainModelDocument,
  graph = createDomainGraph(document),
): RouteAddress[] => {
  const topology = indexRouteAllocationTopology(graph);
  const { contexts, domainContextRefs, evidenceRoots, entryIds, handoffRefs } =
    topology;
  const writer = createRouteAddressWriter(graph, topology);
  const { add, reads, routes, topLevel } = writer;
  const fulfillment = createFulfillmentRouteAllocation(graph, topology, writer);
  const anchored = allocateDomainRoutes(graph, topology, writer);

  // Allocate all addresses before scope filtering; a scoped export must keep the same URIs.
  for (const context of contexts) {
    if (context.kind === 'contract')
      fulfillment.allocateContractRoutes(context.id);
    else if (context.kind === 'pre_contract')
      allocateNegotiationRoutes(graph, context.id, entryIds, anchored, writer);
  }
  fulfillment.allocateBreachRoutes();
  fulfillment.allocateConfirmationRoutes();
  const projectedDetails = new Set(
    routes
      .filter((route) => route.id === `route.read.${route.entityRef}`)
      .map(({ entityRef }) => entityRef),
  );
  for (const entity of evidenceRoots) {
    if (entity.contextRef === undefined || projectedDetails.has(entity.id))
      continue;
    const primary = topLevel(entity.id);
    const contractRef = graph.rootContractOf(entity.contextRef)?.id;
    if (entity.kind === 'other_evidence')
      reads(entity.id, entity.contextRef, primary, {
        contractRef: handoffRefs.has(entity.id) ? contractRef : undefined,
      });
    else
      add(entity.id, entity.contextRef, primary, 'read', '读取资源详情', {
        contractRef,
      });
  }
  return routes.filter(
    (route) =>
      route.method === 'GET' ||
      !domainContextRefs.has(route.contextRef) ||
      graph.getEntity(route.entityRef)?.category === 'participant',
  );
};
