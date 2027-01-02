import {
  discoveryKey,
  indexStoryReview,
  uniqueMatch,
  type DomainGraph,
  type FlowScenarioTrace,
} from '@evidence/model-core';
import { digestCanonicalJson, equalJsonData } from '@evidence/schema';
import type { HealthFinding } from './modelHealthFindings';
import type { WorkbenchBusinessQuestion } from './workbenchBusinessQuestions';

const gaps = {
  missing_causal_dependency: '这一步按哪份前序凭证办理？',
  missing_required_input: '这笔的字段值来自哪里？',
  missing_required_observation: '哪份模拟服务输出能核对这笔的值？',
  unresolvable_derivation: '这笔按哪些输入和计算规则取值？',
  rule_failure: '这笔业务应得到什么结果，依据是什么？',
} as const;

export function deriveSourceBusinessQuestions(
  graph: DomainGraph,
  flows: readonly FlowScenarioTrace[],
  findings: readonly HealthFinding[],
): WorkbenchBusinessQuestion[] {
  const questions: WorkbenchBusinessQuestion[] = [];
  const review = indexStoryReview(graph.document, graph);
  for (const finding of findings) {
    const { gapKind, story, entityId, ruleId } = finding;
    if (
      !story?.stepRef ||
      !entityId ||
      !gapKind ||
      !Object.hasOwn(gaps, gapKind)
    )
      continue;
    const flow = uniqueMatch(
      flows.filter(({ flowId }) => flowId === story.flowId),
    );
    const step =
      flow &&
      uniqueMatch(
        flow.steps.filter(
          ({ ref, origin }) =>
            ref === story.stepRef && (flow.composed || origin === 'local'),
        ),
      );
    if (!flow || !step || step.objectRef !== entityId) continue;
    const field = story.fieldName;
    const attribute = field && graph.attribute(entityId, field);
    if (field && !attribute) continue;
    const derivation = field
      ? graph.derivationRule(entityId, field)
      : undefined;
    const rule = ruleId ? graph.getRule(ruleId) : derivation;
    const formalDispute =
      field &&
      graph.document.disputes?.some(
        (dispute) =>
          dispute.status !== 'accepted' &&
          dispute.fieldTarget?.fieldName === field &&
          review.matches(
            flow.flowId,
            step,
            dispute.fieldTarget.targetStepRef,
          ) &&
          (gapKind !== 'rule_failure' ||
            (!!rule &&
              dispute.evidenceChain.some(
                ({ stepRef, proofField, proofValue }) =>
                  proofField === field &&
                  proofValue !== undefined &&
                  review.matches(flow.flowId, step, stepRef) &&
                  equalJsonData(
                    proofValue,
                    step.derivedAssertions?.[field] ?? step.values[field],
                  ),
              ))),
      );
    const formalAssumption =
      rule &&
      (gapKind === 'rule_failure' || gapKind === 'unresolvable_derivation') &&
      review
        .ownAssumptions(flow.flowId, step.ref)
        .some(
          (decision) =>
            decision.status === 'ai_assumed' &&
            decision.targetRefs.some(
              ({ storyId, stepId, entityIds, ruleIds }) =>
                ruleIds?.includes(rule.id) &&
                (!entityIds?.length || entityIds.includes(entityId)) &&
                (stepId === undefined
                  ? storyId === flow.flowId || storyId === step.storyId
                  : review.matches(flow.flowId, step, { storyId, stepId })),
            ),
        );
    if (formalDispute || formalAssumption) continue;
    const related = new Set<string>();
    const visited = new Set<string>();
    const trace = (ref: string, name?: string): unknown => {
      const key = discoveryKey(ref, name ?? '');
      if (visited.has(key)) return { ref, name };
      visited.add(key);
      const origin = uniqueMatch(
        flow.steps.filter((candidate) => candidate.ref === ref),
      );
      if (!origin) {
        const fixture = uniqueMatch(
          flow.fixtures.filter((candidate) => candidate.ref === ref),
        );
        if (fixture) {
          related.add(fixture.objectRef);
          return {
            ref,
            entityId: fixture.objectRef,
            provenance: fixture.provenance,
            value: name ? fixture.values[name] : fixture.values,
            inputs: fixture.dependsOn.map((input) => trace(input)),
          };
        }
        return { ref, name };
      }
      related.add(origin.objectRef);
      const source = name && origin.receiptFields?.[name];
      return {
        ref,
        entityId: origin.objectRef,
        actor: origin.actorRef,
        recipient: origin.targetActorRef,
        actorInstance: origin.actorInstanceName,
        recipientInstance: origin.recipientInstanceName,
        provenance: origin.provenance,
        asOf: origin.asOf,
        value: name ? origin.values[name] : origin.values,
        expected: name
          ? origin.derivedAssertions?.[name]
          : origin.derivedAssertions,
        source,
        inputs: source
          ? (source.kind === 'reference'
              ? [source.source]
              : source.operands
            ).map((input) => trace(input.ref, input.attribute))
          : origin.basedOn.map((input) => trace(input)),
      };
    };
    const basis = trace(step.ref, field);
    related.delete(entityId);
    const id = JSON.stringify([
      'step-gap',
      flow.flowId,
      step.ref,
      entityId,
      gapKind,
      field,
      ...(ruleId ? [ruleId] : []),
    ]);
    const question = gaps[gapKind as keyof typeof gaps];
    questions.push({
      id,
      title: attribute ? attribute.label : step.entityLabel,
      question,
      shortQuestion: question,
      answers: [],
      entityId,
      entityLabel: step.entityLabel,
      contextRef: step.contextRef,
      relatedEntityIds: [...related],
      steps: [
        {
          storyId: flow.flowId,
          storyTitle: flow.flowTitle,
          entityId,
          stepId: step.stepId,
          stepRef: step.ref,
          sequence: step.sequence,
        },
      ],
      fingerprint: digestCanonicalJson({
        id,
        basis,
        field: attribute
          ? {
              name: attribute.name,
              source: attribute.source,
              valueType: attribute.valueType,
            }
          : undefined,
        rule: rule && {
          id: rule.id,
          expression: rule.expression,
          bindings: rule.bindings,
        },
      }),
      source: {
        gapKind,
        expected:
          field && gapKind === 'rule_failure'
            ? step.derivedAssertions?.[field]
            : undefined,
        field,
        ruleId: rule?.id,
      },
    });
  }
  return questions;
}
