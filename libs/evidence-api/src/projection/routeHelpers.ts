import type { EvidenceKind } from '@evidence/schema';
import type { DeliveryRoute } from './routes.js';
import type { OperationUse } from '../schemas/apiProjectionSchema.js';

/** An expected authorization rejection is an assertion, never a grant. */
export function grantsAccess(use: OperationUse) {
  return (
    use.expectedStatus !== 401 &&
    use.expectedStatus !== 403 &&
    !(use.expectedStatus === 404 && use.actorSlot === 'foreign')
  );
}

export type RouteLifecycleStage = 'pre_contract' | 'signing' | 'fulfillment';

export const routeRequestRefs = (
  route: Pick<DeliveryRoute, 'requestRef' | 'requestRefs'>,
): readonly string[] =>
  route.requestRefs ?? (route.requestRef ? [route.requestRef] : []);

type DetailAddress = Pick<
  DeliveryRoute,
  'id' | 'method' | 'path' | 'itemPath' | 'responseShape'
>;

export const isCanonicalDetailRoute = (route: DetailAddress): boolean =>
  route.method === 'GET' &&
  !route.id.startsWith('route.read-from-') &&
  route.path === route.itemPath &&
  route.responseShape === 'item';

export const findCanonicalDetailRoute = <
  T extends DetailAddress & Pick<DeliveryRoute, 'entityRef'>,
>(
  routes: readonly T[],
  entityRef: string,
): T | undefined =>
  routes.find(
    (route) => route.entityRef === entityRef && isCanonicalDetailRoute(route),
  );

/** A channel can index contracts signed from its proposal, but cannot read contract details. */
export const isProposalContractRead = (
  route: Pick<DeliveryRoute, 'id' | 'method' | 'entityRef' | 'contractRef'>,
): boolean =>
  route.method === 'GET' &&
  route.entityRef === route.contractRef &&
  /^route\.(?:read|list)-from-/.test(route.id);

export const routeLifecycleStageOf = (
  { purpose }: Pick<DeliveryRoute, 'purpose'>,
  evidenceKind?: EvidenceKind,
): RouteLifecycleStage => {
  if (
    purpose === 'open' ||
    purpose === 'propose' ||
    evidenceKind === 'rfp' ||
    evidenceKind === 'proposal'
  )
    return 'pre_contract';
  return purpose === 'sign' || evidenceKind === 'contract'
    ? 'signing'
    : 'fulfillment';
};
