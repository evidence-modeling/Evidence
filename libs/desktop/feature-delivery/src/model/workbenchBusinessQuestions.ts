import {
  deriveBusinessQuestions,
  type BusinessQuestion,
  type DomainGraph,
  type FlowScenarioTrace,
} from '@evidence/model-core';
import { canonicalStepRef, digestCanonicalJson } from '@evidence/schema';
import type { LiveDeliveryPreview } from '@evidence/desktop-contracts/delivery';

export type WorkbenchBusinessQuestion = Omit<BusinessQuestion, 'code'> & {
  shortQuestion: string;
  gap?: { id: string; flowId: string; stepRef: string; fieldName?: string };
};

const shortQuestions: Record<
  BusinessQuestion['code'],
  (subject: string) => string
> = {
  unpaired_fulfillment_stub: (subject) => `哪项履约请求需要用${subject}确认？`,
  unhedged_breach_chain: (subject) =>
    `如果${subject}没有完成，双方接下来怎么处理？`,
  dead_end_request: (subject) => `如果${subject}未履行，双方接下来怎么处理？`,
  missing_breach_rule: (subject) => `什么情况下${subject}应按违约处理？`,
  direct_foreign_confirmation: (subject) => `${subject}的外部凭证由谁提供？`,
  unbound_role_socket: (subject) => `办理${subject}时，需要哪张外部凭证？`,
  missing_channel_subject: (subject) => `${subject}涉及哪项业务？`,
  vacant_responsibility: (subject) => `${subject}代表哪一方的主张或交付？`,
  unbound_party_role: (subject) => `谁在${subject}中担任尚未明确的参与方？`,
  untraced_key_amount: (subject) => `${subject}的金额以什么为准？`,
  missing_fulfillment_confirmation: (subject) =>
    `什么凭证可以确认${subject}已履行？`,
  counterparty_obligation: (subject) => `${subject}之后，另一方还需要做什么？`,
  foreign_evidence_provider: (subject) => `${subject}所需的外部凭证由谁提供？`,
  unsigned_channel_offer: (subject) => `${subject}之后，双方怎么决定是否继续？`,
};

type Readiness = NonNullable<LiveDeliveryPreview['storyReadiness']>;

export function deriveWorkbenchBusinessQuestions(
  graph: DomainGraph,
  flows: readonly FlowScenarioTrace[],
  readiness: Readiness | undefined,
): WorkbenchBusinessQuestion[] {
  const questions: WorkbenchBusinessQuestion[] = deriveBusinessQuestions(
    graph,
  ).map((item) => ({
    ...item,
    shortQuestion: shortQuestions[item.code](`「${item.entityLabel}」`),
  }));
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
        let shortQuestion: string;
        switch (gap.kind) {
          case 'missing_causal_dependency':
            title = '前置凭证依据';
            shortQuestion = `${subject}要以哪张凭证为依据？`;
            question = `${subject}要以哪一步的哪张凭证为依据？没有这张凭证时，业务应继续还是暂停？`;
            break;
          case 'unresolvable_derivation':
            title = '业务数据计算依据';
            shortQuestion = `${subject}应如何计算？`;
            question = `${subject}应如何计算？计算需要哪些真实数据，它们由谁或哪个环节提供？`;
            break;
          case 'missing_required_input':
          case 'missing_required_observation':
            if (!field) continue;
            title = '演练数据来源';
            shortQuestion = `实际业务中，${subject}由谁提供？`;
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
          shortQuestion,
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
