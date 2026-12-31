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
  parentEntityRefs: readonly string[];
  entityRef: string;
  conflictStatus: ProblemStatus<'state.conflict'>;
  conflictCode: 'state.conflict';
}

export interface RouteAddress {
  id: string;
  namingId: string;
  entityKey: string;
  operationId: string;
  method: DeliveryRouteMethod;
  path: string;
  purpose: DeliveryRoutePurpose;
  breachBranch?: DeliveryBreachBranch;
  channelBasisRef?: string;
  subjectInputs?: readonly ChannelSubjectInput[];
  contextRef: string;
  entityRef: string;
  contractRef: string | null;
  requestRef: string | null;
  requestRefs?: readonly string[];
  confirmationRef: string | null;
  summary: string;
  accepted: boolean;
  shape: 'singleton' | 'collection';
  uniquenessScope?: RouteUniquenessScope;
  lineageRefs: readonly string[];
  causalPredecessors: readonly string[];
  responseShape: 'item' | 'collection';
  collectionRel?: string;
  parameterEntityRefs: Readonly<Record<string, string>>;
  itemPath: string;
}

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
