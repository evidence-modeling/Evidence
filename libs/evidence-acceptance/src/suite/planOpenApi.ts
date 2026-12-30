import {
  AcceptancePlanError,
  openApiResponseDigests,
  type AcceptancePlan,
} from '@evidence/acceptance-compiler';
import { equalJsonData } from '@evidence/schema';
import type { DeliveryBundle } from '@evidence/api';

export function validatePlanDelivery(
  plan: AcceptancePlan,
  delivery: Pick<DeliveryBundle, 'openapi'> &
    Partial<Pick<DeliveryBundle, 'modelId' | 'digests'>>,
): void {
  if (
    (delivery.modelId !== undefined &&
      delivery.modelId !== plan.source.modelId) ||
    (delivery.digests && delivery.digests.model !== plan.source.modelDigest)
  )
    throw new AcceptancePlanError(
      'SNAPSHOT',
      'Delivery does not match the plan model',
    );
  if (!delivery.openapi)
    throw new AcceptancePlanError(
      'BINDING',
      'Rendering requires the delivery OpenAPI',
    );
  validatePlanOpenApi(plan, delivery.openapi);
}

export function validatePlanOpenApi(
  plan: AcceptancePlan,
  openApi: object,
): void {
  const actual = openApiResponseDigests(openApi, plan.data.flows);
  if (!equalJsonData(actual, plan.data.openApiResponses))
    throw new AcceptancePlanError(
      'BINDING',
      'OpenAPI responses do not match the plan',
    );
}
