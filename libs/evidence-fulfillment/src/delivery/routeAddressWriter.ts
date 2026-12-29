import { fixedProblem } from '@evidence/delivery-contracts';
import {
  isChannelEvidence,
  type ChannelSubjectInput,
  type DomainGraph,
} from '@evidence/model-core';
import type { ParticipantEntityAST } from '@evidence/schema';
import type {
  DeliveryBreachBranch,
  DeliveryRoutePurpose,
  RouteAddress,
  RouteUniquenessScope,
} from './routeAddressing.js';
import type { RouteAllocationTopology } from './routeAllocationTopology.js';
import {
  allocateResourceRoots,
  createEntitySegmentAllocator,
  operationIdFor,
  pluralSegmentOf,
  itemParameterOf,
  rawSegmentOf,
} from './segments.js';

const singletonConflict = fixedProblem('state.conflict');

/** Read the child endpoint regardless of the relationship's arrow direction. */
export const childShape = (
  graph: DomainGraph,
  parent: string,
  child: string,
): 'singleton' | 'collection' => {
  let singleton = false;
  for (const edge of [
    ...graph.outgoing(child),
    ...(parent === child ? [] : graph.incoming(child)),
  ]) {
    if (edge.kind === 'plays_role') continue;
    const cardinality =
      edge.sourceRef === child && edge.targetRef === parent
        ? edge.sourceCardinality
        : edge.sourceRef === parent && edge.targetRef === child
          ? edge.targetCardinality
          : undefined;
    if (!cardinality) continue;
    if (cardinality.max !== 1) return 'collection';
    singleton = true;
  }
  return singleton ? 'singleton' : 'collection';
};

export type RouteLocation = {
  entityRef: string;
  path: string;
  itemPath: string;
  shape: RouteAddress['shape'];
  parameterEntityRefs: Record<string, string>;
  /** Includes singleton parents whose IDs do not occur in the URI. */
  ancestors: readonly string[];
};

type RouteReferences = {
  contractRef?: string;
  requestRef?: string;
  requestRefs?: readonly string[];
  confirmationRef?: string;
  channelBasisRef?: string;
  subjectInputs?: readonly ChannelSubjectInput[];
};

export const childSegment = (
  entityKey: string,
  shape: RouteLocation['shape'],
) =>
  shape === 'singleton' ? rawSegmentOf(entityKey) : pluralSegmentOf(entityKey);

export function createRouteAddressWriter(
  graph: DomainGraph,
  {
    evidenceRoots,
    hierarchies,
    branchEntities,
  }: Pick<
    RouteAllocationTopology,
    'evidenceRoots' | 'hierarchies' | 'branchEntities'
  >,
) {
  const evidenceById = new Map(
    evidenceRoots.map((entity) => [entity.id, entity]),
  );
  const keyOf = (ref: string) => graph.getEntity(ref)!.key;
  const entitySegments = (
    refs: readonly string[],
    segmentFor?: (key: string, ref: string) => string,
    reserved?: readonly string[],
  ) => createEntitySegmentAllocator(refs, keyOf, segmentFor, reserved);
  const { segments: rootSegments, nounOf } = allocateResourceRoots([
    ...evidenceRoots.map(({ id, key, kind }) => ({
      id,
      key,
      evidenceKind: kind,
    })),
    ...hierarchies.flatMap(({ roots }) => roots),
  ]);
  const routes: RouteAddress[] = [];
  const address = (
    path: string,
    entityRef: string,
    shape: RouteAddress['shape'],
    parent?: RouteLocation,
    itemParameter = itemParameterOf(keyOf(entityRef), 'domain'),
  ): RouteLocation => {
    let parameter = itemParameter;
    if (parent?.parameterEntityRefs[parameter] !== undefined) {
      const fallback = operationIdFor('item', keyOf(entityRef)) + 'Id';
      parameter = fallback;
      for (
        let suffix = 2;
        Object.hasOwn(parent.parameterEntityRefs, parameter);
        suffix++
      )
        parameter = fallback + suffix;
    }
    return {
      path,
      itemPath: shape === 'singleton' ? path : path + '/{' + parameter + '}',
      shape,
      parameterEntityRefs: {
        ...parent?.parameterEntityRefs,
        ...(shape === 'collection' ? { [parameter]: entityRef } : {}),
      },
      ancestors: parent ? [...parent.ancestors, parent.entityRef] : [],
      entityRef,
    };
  };
  const add = (
    entityRef: string,
    contextRef: string,
    location: RouteLocation,
    purpose: DeliveryRoutePurpose,
    summary: string,
    refs: RouteReferences = {},
    suffix?: string | { identity: string; name: string; item?: true },
    primary?: RouteLocation,
    breachBranch?: DeliveryBreachBranch,
  ): void => {
    const entity = graph.getEntity(entityRef);
    if (entity?.category !== 'evidence' && entity?.category !== 'participant')
      return;
    const reading = purpose === 'read';
    const accepted =
      (purpose === 'request' || purpose === 'compensate') &&
      entity?.category === 'evidence' &&
      entity.asyncAcceptance === true;
    const collectionRead =
      reading &&
      suffix !== undefined &&
      !(typeof suffix === 'object' && suffix.item);
    const item = primary ?? location;
    const parameterEntityRefs = { ...item.parameterEntityRefs };
    const path = (
      reading && !collectionRead ? location.itemPath : location.path
    ).replace(/\{([^{}]+)\}/g, (part, name: string) => {
      const ref = location.parameterEntityRefs[name]!;
      let parameter = name;
      for (
        let suffix = 2;
        parameterEntityRefs[parameter] !== undefined &&
        parameterEntityRefs[parameter] !== ref;
        suffix++
      ) {
        parameter = name + suffix;
      }
      parameterEntityRefs[parameter] = ref;
      return parameter === name ? part : `{${parameter}}`;
    });
    const identity =
      typeof suffix === 'object' ? suffix.identity : (suffix ?? purpose);
    const name = typeof suffix === 'object' ? suffix.name : (suffix ?? purpose);
    const lineageRefs = reading
      ? []
      : [
          ...new Set([
            ...location.ancestors,
            refs.contractRef,
            refs.requestRef,
            ...(refs.requestRefs ?? []),
            breachBranch?.breachedRequestRef,
            refs.channelBasisRef,
            ...graph.outgoing(entityRef).flatMap((edge) => {
              if (
                edge.kind !== 'references' ||
                (edge.flowKind ?? 'primary') !== 'primary'
              )
                return [];
              const target = graph.getEntity(edge.targetRef);
              // The address carries the selected channel alternative, if any.
              if (
                isChannelEvidence(target) &&
                graph
                  .negotiationPredecessors(entityRef)
                  .some(({ id }) => id === target.id)
              )
                return [];
              return target?.category === 'evidence' ||
                target?.category === 'participant'
                ? [target.id]
                : [];
            }),
          ]),
        ]
          .filter(
            (ref): ref is string => ref !== undefined && ref !== entityRef,
          )
          .sort();
    const uniquenessScope: RouteUniquenessScope | undefined =
      !reading && location.shape === 'singleton'
        ? {
            parentEntityRefs: Array.from(
              path.matchAll(/\{([^{}]+)\}/g),
              ([, name]) => parameterEntityRefs[name!]!,
            ),
            entityRef,
            conflictStatus: singletonConflict.status,
            conflictCode: singletonConflict.code,
          }
        : undefined;
    routes.push({
      id: 'route.' + identity + '.' + entityRef,
      namingId: 'route.' + name + '.' + entity.key,
      entityKey: entity.key,
      operationId: operationIdFor(name, entity.key),
      method: reading ? 'GET' : 'POST',
      path,
      purpose,
      ...(breachBranch === undefined ? {} : { breachBranch }),
      ...(refs.channelBasisRef === undefined
        ? {}
        : { channelBasisRef: refs.channelBasisRef }),
      ...(refs.subjectInputs?.length
        ? { subjectInputs: refs.subjectInputs }
        : {}),
      contextRef,
      entityRef,
      contractRef: refs.contractRef ?? null,
      requestRef: refs.requestRef ?? null,
      ...(refs.requestRefs === undefined
        ? {}
        : { requestRefs: refs.requestRefs }),
      confirmationRef: refs.confirmationRef ?? null,
      summary,
      accepted,
      shape: location.shape,
      ...(uniquenessScope && { uniquenessScope }),
      lineageRefs,
      causalPredecessors: lineageRefs.filter(
        (ref) => graph.getEntity(ref)?.category === 'evidence',
      ),
      itemPath: item.itemPath,
      responseShape: collectionRead ? 'collection' : 'item',
      ...(collectionRead
        ? { collectionRel: `ev:${pluralSegmentOf(entity.key)}` }
        : {}),
      parameterEntityRefs,
    });
  };
  const reads = (
    entityRef: string,
    contextRef: string,
    primary: RouteLocation,
    refs: RouteReferences = {},
    list: RouteLocation = primary,
    listId = 'list',
  ) => {
    add(entityRef, contextRef, primary, 'read', '读取资源详情', refs);
    if (list.shape === 'collection')
      add(
        entityRef,
        contextRef,
        list,
        'read',
        '读取资源集合',
        refs,
        listId,
        primary,
      );
  };
  const contextualRead = (
    contextRef: string,
    entrance: RouteLocation,
    canonical: RouteLocation,
    refs: RouteReferences = {},
    breachBranch?: DeliveryBreachBranch,
  ) => {
    const parentRef = entrance.ancestors.at(-1)!;
    const item = entrance.shape === 'singleton';
    // Branches between the same entity types can have distinct addresses.
    const disambiguator = breachBranch
      ? `-${breachBranch.relationshipRef}`
      : '';
    const prefix = item ? 'read-from-' : 'list-from-';
    add(
      entrance.entityRef,
      contextRef,
      entrance,
      'read',
      item ? '读取资源详情' : '读取资源集合',
      refs,
      {
        identity: prefix + parentRef + disambiguator,
        name: prefix + keyOf(parentRef) + disambiguator,
        ...(item && { item: true }),
      },
      canonical,
      breachBranch,
    );
  };
  const topLevel = (entityRef: string) => {
    const evidence = evidenceById.get(entityRef);
    const noun = nounOf(entityRef);
    return address(
      '/' + rootSegments.segmentOf(entityRef),
      entityRef,
      'collection',
      undefined,
      evidence === undefined
        ? undefined
        : itemParameterOf(
            noun,
            evidence.kind === 'contract'
              ? 'contract'
              : evidence.kind === 'rfp' && noun === rawSegmentOf(evidence.key)
                ? 'domain'
                : 'evidence',
          ),
    );
  };
  const downstreamOf = (entityRef: string, entrance: RouteLocation) =>
    entrance.shape === 'singleton' && !branchEntities.has(entityRef)
      ? entrance
      : topLevel(entityRef);

  function participantRoutes(
    participant: ParticipantEntityAST,
    contextRef: string,
    parent: RouteLocation,
  ) {
    const { id } = participant;
    const first = routes.length;
    reads(id, contextRef, parent);
    if (participant.access) {
      const detail = routes[first]!;
      for (const [purpose, method, verb] of [
        ['create', 'POST', '创建'],
        ['update', 'PATCH', '更新'],
        ['replace', 'PUT', '替换'],
        ['delete', 'DELETE', '删除'],
      ] as const) {
        if (!participant.access.some((grant) => grant.operation === purpose))
          continue;
        routes.push({
          ...detail,
          id: `route.${purpose}.${id}`,
          namingId: `route.${purpose}.${participant.key}`,
          operationId: operationIdFor(purpose, participant.key),
          method,
          purpose,
          path: purpose === 'create' ? parent.path : parent.itemPath,
          summary: verb + participant.label,
        });
      }
    }
  }

  return {
    address,
    add,
    reads,
    contextualRead,
    participantRoutes,
    rootSegment: (ref: string) => rootSegments.segmentOf(ref),
    keyOf,
    entitySegments,
    topLevel,
    downstreamOf,
    get routes(): readonly RouteAddress[] {
      return routes;
    },
  };
}

export type RouteAddressWriter = ReturnType<typeof createRouteAddressWriter>;
