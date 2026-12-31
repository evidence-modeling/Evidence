import {
  deliveryStoryNegativeCases,
  indexDeliveryOccurrences,
} from '@evidence/acceptance-compiler';
import type { LiveDeliveryPreview } from '@evidence/desktop-contracts/delivery';

/** A shared route does not make negative examples interchangeable between calls. */
export function sourceContract(
  analysis: LiveDeliveryPreview,
  flowId: string,
  ref: string,
  entityId: string,
  stepId: string,
) {
  const index = indexDeliveryOccurrences(analysis);
  const call = index.storyCall(flowId, ref);
  if (
    !call ||
    call.step.stepId !== stepId ||
    call.step.workObjectRef !== entityId ||
    !call.step.routeId
  )
    return;
  const binding = index.routeBinding(call.step.routeId);
  if (!binding || binding.route.entityRef !== entityId) return;
  return {
    binding,
    negativeCases: deliveryStoryNegativeCases(index, call),
    sequence: call.step.sequence,
  };
}
