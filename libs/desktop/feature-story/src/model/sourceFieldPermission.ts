import { indexStoryReview, storyTarget } from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';

export function sourceFieldPermission(
  document: DomainModelDocument,
  scene: { storyId: string; stepId: string; stepRef?: string },
  entityRef: string,
  rootId?: string | null,
) {
  const flowId = rootId ?? scene.storyId;
  const row = storyTarget(document, flowId, scene.stepRef ?? scene.stepId);
  const review =
    row && (document.disputes?.length || document.assumptions?.length)
      ? indexStoryReview(document)
      : undefined;
  return ({ name, ruleRef }: { name: string; ruleRef?: string }) =>
    !document.disputes?.some(
      ({ status, fieldTarget }) =>
        status !== 'accepted' &&
        fieldTarget?.fieldName === name &&
        (!row || review?.matches(flowId, row, fieldTarget.targetStepRef)),
    ) &&
    !document.assumptions?.some(
      ({ status, targetRefs }) =>
        status === 'ai_assumed' &&
        targetRefs.some((target) => {
          if (
            target.stepId &&
            row &&
            !review?.matches(flowId, row, {
              storyId: target.storyId,
              stepId: target.stepId,
            })
          )
            return false;
          return (
            (ruleRef && target.ruleIds?.includes(ruleRef)) ||
            target.entityIds?.includes(entityRef) ||
            ((target.storyId === flowId || target.storyId === scene.storyId) &&
              !target.entityIds?.length &&
              !target.ruleIds?.length)
          );
        }),
    );
}
