import type { DomainModelDocument } from '@evidence/schema';
export function sourceFieldPermission(
  document: DomainModelDocument,
  scene: { storyId: string; stepId: string },
  entityRef: string,
) {
  return ({ name, ruleRef }: { name: string; ruleRef?: string }) =>
    !document.disputes?.some(
      ({ status, fieldTarget }) =>
        status !== 'accepted' &&
        fieldTarget?.fieldName === name &&
        fieldTarget.targetStepRef.storyId === scene.storyId &&
        fieldTarget.targetStepRef.stepId === scene.stepId,
    ) &&
    !document.assumptions?.some(
      ({ status, targetRefs }) =>
        status === 'ai_assumed' &&
        targetRefs.some(
          (target) =>
            (ruleRef && target.ruleIds?.includes(ruleRef)) ||
            target.entityIds?.includes(entityRef) ||
            (target.storyId === scene.storyId &&
              (!target.stepId || target.stepId === scene.stepId) &&
              !target.entityIds?.length &&
              !target.ruleIds?.length),
        ),
    );
}
