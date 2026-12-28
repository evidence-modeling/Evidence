import {
  deriveBusinessQuestions,
  type BusinessQuestion,
  type DomainGraph,
  type FlowScenarioTrace,
} from '@evidence/model-core';
import { canonicalStepRef, digestCanonicalJson } from '@evidence/schema';
import type { LiveDeliveryPreview } from '@evidence/desktop-contracts/delivery';

export type WorkbenchBusinessQuestion = Omit<BusinessQuestion, 'code'> & {
  gap?: { id: string; flowId: string; stepRef: string; fieldName?: string };
};

type Readiness = NonNullable<LiveDeliveryPreview['storyReadiness']>;

export function deriveWorkbenchBusinessQuestions(
  graph: DomainGraph,
  flows: readonly FlowScenarioTrace[],
  readiness: Readiness | undefined,
): WorkbenchBusinessQuestion[] {
  const questions: WorkbenchBusinessQuestion[] = deriveBusinessQuestions(graph);
  if (!readiness?.length) return questions;
  const authored = new Map(
    flows
      .filter(({ source }) => source === 'authored')
      .map((flow) => [flow.flowId, flow]),
  );
  const seen = new Set<string>();
  for (const report of readiness) {
    const flow = authored.get(report.storyId);
    if (!flow || report.template) continue;
    for (const { stepKey, ownGaps } of report.steps) {
      if (!stepKey || !ownGaps.length) continue;
      const step = flow.steps.find(({ ref }) => ref === stepKey);
      if (!step || (!flow.journey && step.origin !== 'local')) continue;
      const entity = graph.getEntity(step.entityId);
      if (!entity) continue;
      for (const gap of ownGaps) {
        if (
          gap.entityId !== step.entityId ||
          gap.stepId !== step.stepId ||
          gap.stepSequence !== step.sequence
        )
          continue;
        const field = entity.attributes?.find(
          ({ name }) => name === gap.fieldName,
        );
        const subject = field ? `「${field.label}」` : '这一步';
        let title: string;
        let question: string;
        switch (gap.kind) {
          case 'missing_causal_dependency':
            title = '前置凭证依据';
            question = `${subject}要以哪一步的哪张凭证为依据？没有这张凭证时，业务应继续还是暂停？`;
            break;
          case 'unresolvable_derivation':
            title = '业务数据计算依据';
            question = `${subject}应如何计算？计算需要哪些真实数据，它们由谁或哪个环节提供？`;
            break;
          case 'missing_required_input':
          case 'missing_required_observation':
            if (!field) continue;
            title = '演练数据来源';
            question = `演练还缺少${subject}。实际业务由谁或哪个环节提供这个值？如需补样例，哪份单据可以作为依据？`;
            break;
          default:
            continue;
        }
        const id = JSON.stringify([
          'step-gap',
          flow.flowId,
          step.ref,
          gap.kind,
          gap.fieldName,
        ]);
        if (seen.has(id)) continue;
        seen.add(id);
        const contextRef = step.contextRef ?? flow.primaryContextRef;
        questions.push({
          id,
          title,
          question,
          answers: [],
          entityId: entity.id,
          entityLabel: entity.label,
          relatedEntityIds: [],
          contextRef,
          contextLabel: contextRef
            ? graph.getEntity(contextRef)?.label
            : undefined,
          steps: [
            {
              storyId: step.storyId,
              storyTitle: flow.flowTitle,
              entityId: entity.id,
              stepId: step.stepId,
              stepRef: canonicalStepRef(step.storyId, step.stepId),
              sequence: step.sequence,
            },
          ],
          gap: {
            id: `${flow.flowId}-${gap.stepSequence}-${gap.kind}-${gap.fieldName ?? ''}`,
            flowId: flow.flowId,
            stepRef: step.ref,
            fieldName: field?.name,
          },
          fingerprint: digestCanonicalJson({
            id,
            step: step.stepHash,
            field,
            problem: gap.message,
            binding: gap.bindingDiagnostic,
          }),
        });
      }
    }
  }
  return questions;
}
