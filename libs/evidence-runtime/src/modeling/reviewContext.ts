import {
  storyExecutionPlan,
  analyzeStoryFlows,
  createDomainGraph,
  createStoryIndex,
  indexStoryReview,
  inspectModelHealth,
  type FlowScenarioTrace,
  type FlowStepTrace,
  type StoryReviewIndex,
} from '@evidence/model-core';
import {
  readWorkspaceConfig,
  resolveWorkspaceConfig,
} from '@evidence/model-io';
import type {
  ModelingMode,
  ModelingWorkbenchReview,
  ModelingWorkbenchSelection,
} from '@evidence/protocol/modeling';
import {
  digestCanonicalJson,
  type DomainModelDocument,
  type RuleAST,
} from '@evidence/schema';
import { projectDraftStoryInputs } from '../preview.js';
import type {
  ReviewCommentScope,
  ReviewOccurrenceScope,
} from './reviewOccurrences.js';
import type { ReviewDisputeScope } from './reviewDisputes.js';
import {
  resolveEvolutionContext,
  type EvolutionReviewContext,
} from './evolution.js';

import type { ReviewFulfillmentScope } from './reviewFulfillment.js';
type Target = ModelingWorkbenchReview['target'];
type Choice = { revision: number; assumptionId: string; choice: string };
export type ReviewEngineeringScope = {
  entityId: string;
  fieldName: string;
} & (
  | { operation: 'edit_derivation'; ruleId: string }
  | { operation: 'set_derived' | 'restore_derivation' }
);

type ReviewFlow = {
  id: string;
  title?: string;
  composition: boolean;
  contextId?: string;
  contextTitle?: string;
};
type ReviewStep = {
  ref: string;
  storyId: string;
  storyTitle?: string;
  stepId: string;
  instance?: string;
  entityId: string;
  title?: string;
  activity?: string;
  narration?: string;
  contextId?: string;
  contextTitle?: string;
  provenance?: FlowStepTrace['provenance'];
};
export interface ReviewPromptContext {
  revision: number;
  intent:
    | 'discussion'
    | 'draft'
    | 'simulation'
    | 'adopt_choice'
    | 'apply_comments'
    | 'engineer_field'
    | 'challenge_field'
    | 'supplement_dispute';
  flow?: ReviewFlow;
  selectedStep?: ReviewStep;
  review: { kind: Target['kind'] } & Record<string, unknown>;
}

export function reviewTargetKey(target: Target) {
  switch (target.kind) {
    case 'assumption':
    case 'dispute':
      return digestCanonicalJson([target.kind, target.id]);
    case 'field':
      return digestCanonicalJson([
        target.kind,
        target.entityId,
        target.fieldName,
        target.engineering,
      ]);
    case 'comments':
      return digestCanonicalJson([
        target.kind,
        target.comments
          .map(({ storyId, stepId, fieldName, stepRef }) =>
            JSON.stringify([storyId, stepId, fieldName, stepRef]),
          )
          .sort(),
      ]);
    case 'gap':
      return digestCanonicalJson([
        target.kind,
        target.id,
        [...target.entityIds].sort(),
      ]);
    default:
      return digestCanonicalJson(target);
  }
}

const short = (value: string | undefined) => value?.slice(0, 480);
const briefRule = (rule: RuleAST, contextTitle: string | undefined) => ({
  id: rule.id,
  label: short(rule.label),
  kind: rule.kind,
  contextId: rule.contextRef,
  contextTitle: short(contextTitle),
  subjectId: rule.trigger?.subjectRef,
  target: rule.target,
  expression: short(rule.expression),
  counterexamples: rule.counterexamples?.slice(0, 5).map((example) => ({
    id: example.id,
    title: short(example.title),
    storyId: example.storyId,
    stepId: example.atStepId,
  })),
});
function unavailable(): never {
  throw Error('review.target_stale');
}

export function resolveReviewContext(
  root: string,
  document: DomainModelDocument,
  { revision, target }: ModelingWorkbenchReview,
  selection: ModelingWorkbenchSelection | undefined,
  mode: ModelingMode,
  trustedUserInput: boolean | undefined,
): {
  choice?: Choice;
  occurrences?: ReviewOccurrenceScope;
  comments?: ReviewCommentScope;
  dispute?: ReviewDisputeScope;
  engineering?: ReviewEngineeringScope;
  fulfillment?: ReviewFulfillmentScope;
  evolution?: EvolutionReviewContext;
  focusSelection?: ModelingWorkbenchSelection;
  focusField?: string;
  context: ReviewPromptContext;
} {
  const index = selection && createStoryIndex(document);
  const graph = index ? index.graph : createDomainGraph(document);
  const flow =
    index &&
    index.flows.find(
      (item) => item.flowId === selection?.flowId && item.source === 'authored',
    );
  if (selection && !flow) unavailable();
  let reviewIndex: StoryReviewIndex | undefined;
  const readReview = () => (reviewIndex ??= indexStoryReview(document, graph));
  const selectedOccurrence = (item: FlowScenarioTrace, key: string) => {
    const row = readReview().target(item.flowId, key);
    return row && item.steps.find(({ ref }) => ref === row.ref);
  };
  const selected =
    selection?.stepRef && flow
      ? selectedOccurrence(flow, selection.stepRef)
      : undefined;
  if (selection?.stepRef && !selected) unavailable();

  const entity = (id: string) => {
    const item = graph.getEntity(id) ?? unavailable();
    return { id: item.id, label: short(item.label), kind: item.category };
  };
  const ruleLabels = (ids: Iterable<string>) => {
    const rules = [];
    for (const id of new Set(ids)) {
      const rule = graph.getRule(id);
      if (rule)
        rules.push(briefRule(rule, graph.getEntity(rule.contextRef)?.label));
      if (rules.length >= 8) break;
    }
    return rules;
  };
  const story = (id: string) => document.stories.find((item) => item.id === id);
  const briefFlow = (item: FlowScenarioTrace) => ({
    id: item.flowId,
    title: short(item.flowTitle),
    composition: !!item.composed,
    contextId: item.primaryContextRef,
    contextTitle: item.primaryContextRef
      ? short(graph.getEntity(item.primaryContextRef)?.label)
      : undefined,
  });
  const briefStep = (step: FlowStepTrace) => ({
    ref: step.ref,
    storyId: step.storyId,
    storyTitle: short(story(step.storyId)?.title),
    stepId: step.stepId,
    instance: short(step.instanceLabel),
    entityId: step.entityId,
    title: short(step.entityLabel),
    activity: short(step.activity),
    narration: short(step.narration),
    contextId: step.contextRef,
    contextTitle: step.contextRef
      ? short(graph.getEntity(step.contextRef)?.label)
      : undefined,
    provenance: step.provenance,
  });
  const field = (
    entityId: string,
    name: string,
    occurrence?: FlowStepTrace,
  ) => {
    const attribute = graph.attribute(entityId, name);
    if (!attribute && !(name === 'asOf' && occurrence)) unavailable();
    const value = name === 'asOf' ? occurrence?.asOf : occurrence?.values[name];
    return {
      name,
      label: short(attribute?.label ?? '业务时点'),
      valueType: attribute?.valueType,
      ...(value !== undefined &&
        JSON.stringify(value).length <= 480 && { value }),
    };
  };
  const uniqueOccurrence = (storyId: string, stepId: string, ref?: string) => {
    let step: FlowStepTrace | undefined;
    const actual = ref && flow ? selectedOccurrence(flow, ref) : undefined;
    for (const occurrence of selected ? [selected] : (flow?.steps ?? [])) {
      if (
        (ref && occurrence !== actual) ||
        occurrence.storyId !== storyId ||
        occurrence.stepId !== stepId
      )
        continue;
      if (step) unavailable();
      step = occurrence;
    }
    return step ?? unavailable();
  };
  const instanceRefs = mode === 'W' && flow ? new Set<string>() : undefined;
  const bindOccurrence = (step: FlowStepTrace | undefined, exact = false) => {
    if (
      instanceRefs &&
      flow &&
      step &&
      (exact ||
        flow.composed ||
        step.origin !== 'local' ||
        step.storyId !== flow.flowId)
    )
      instanceRefs.add(step.ref);
  };
  let reviewStep = selected;
  let focusSelection: ModelingWorkbenchSelection | undefined;
  let focusField: string | undefined;

  let choice: Choice | undefined;
  let comments: ReviewCommentScope | undefined;
  let dispute: ReviewDisputeScope | undefined;
  let engineering: ReviewEngineeringScope | undefined;
  let fulfillment: ReviewFulfillmentScope | undefined;
  let evolution: EvolutionReviewContext | undefined;
  const canWrite = mode === 'W' && trustedUserInput === true;
  let intent: ReviewPromptContext['intent'] = 'discussion';
  let detail: ReviewPromptContext['review'];
  switch (target.kind) {
    case 'assumption': {
      const item =
        document.assumptions?.find(({ id }) => id === target.id) ??
        unavailable();
      if (!flow) unavailable();
      const review = readReview();
      const matching = (step: FlowStepTrace) =>
        review.ownAssumptions(flow.flowId, step.ref).includes(item);
      if (!(selected ? matching(selected) : flow.steps.some(matching)))
        unavailable();
      intent = 'discussion';
      if (target.choice !== undefined) {
        if (mode !== 'W' || !trustedUserInput)
          throw Error('review.choice_not_authorized');
        if (
          item.status !== 'ai_assumed' ||
          !target.choice.trim() ||
          target.choice !== target.choice.trim() ||
          item.currentChoice === target.choice
        )
          throw Error('review.choice_unavailable');
        choice = { revision, assumptionId: item.id, choice: target.choice };
        intent = 'adopt_choice';
      }
      const objects = new Set<string>();
      const rules = new Set<string>();
      for (const link of item.targetRefs) {
        for (const id of link.entityIds ?? []) objects.add(id);
        for (const id of link.ruleIds ?? []) rules.add(id);
        if (link.stepId) {
          const step = review.target(link.storyId, link.stepId)?.step;
          if (step)
            objects.add(
              'workObjectRef' in step
                ? step.workObjectRef
                : 'entityRef' in step
                  ? step.entityRef
                  : step.evidenceRef,
            );
        } else if (!link.entityIds?.length && !link.ruleIds?.length) {
          for (const row of storyExecutionPlan(document, link.storyId)?.rows ??
            [])
            objects.add(row.entityRef);
        }
      }
      if (selected) objects.add(selected.entityId);
      for (const id of objects)
        for (const rule of graph.rulesAffecting(id)) rules.add(rule.id);
      detail = {
        kind: target.kind,
        id: item.id,
        summary: short(item.summary),
        rationale: short(item.rationale),
        impact: item.impact,
        status: item.status,
        currentChoice: short(item.currentChoice),
        alternatives: item.alternatives.map(({ label, businessEffect }) => ({
          label: short(label),
          businessEffect: short(businessEffect),
        })),
        ...(choice && { requestedChoice: choice.choice }),
        targets: item.targetRefs.slice(0, 8).map(({ storyId, stepId }) => ({
          storyId,
          stepId,
          title: short(story(storyId)?.title),
        })),
        objects: [...objects].slice(0, 8).map(entity),
        rules: ruleLabels(rules),
      };
      break;
    }
    case 'dispute': {
      const item =
        document.disputes?.find(({ id }) => id === target.id) ?? unavailable();
      if (!flow) unavailable();
      const review = readReview();
      const legacyProof =
        !item.fieldTarget &&
        item.evidenceChain.find(({ stepRef }) =>
          flow.steps.some(
            (step) =>
              (flow.composed || step.origin === 'local') &&
              review.matches(flow.flowId, step, stepRef),
          ),
        );
      const fieldTarget =
        item.fieldTarget ??
        (legacyProof && {
          targetStepRef: legacyProof.stepRef,
          fieldName: legacyProof.proofField,
        });
      if (!fieldTarget) unavailable();
      const anchor = fieldTarget.targetStepRef;
      const matches = (selected ? [selected] : flow.steps).filter((step) =>
        review.matches(flow.flowId, step, anchor),
      );
      if (matches.length !== 1) unavailable();
      const disputeStep = matches[0]!;
      reviewStep = disputeStep;
      focusField = fieldTarget.fieldName;
      bindOccurrence(disputeStep);
      if (target.supplement) {
        if (!canWrite) throw Error('review.write_not_authorized');
        if (!flow || item.status !== 'gap_reported') unavailable();
        intent = 'supplement_dispute';
        dispute = {
          flowId: flow.flowId,
          stepRef: disputeStep.ref,
          fieldTarget,
          disputeId: item.id,
        };
      }
      detail = {
        kind: target.kind,
        id: item.id,
        title: short(item.title),
        status: item.status,
        challenger: short(item.challengerRole),
        claim: target.supplement ? item.claim : short(item.claim),
        verdict: short(item.verdict),
        suggestedGapFix: short(item.suggestedGapFix),
        field: field(disputeStep.entityId, fieldTarget.fieldName, disputeStep),
        evidence: item.evidenceChain
          .slice(0, 8)
          .map(({ stepRef, proofField, evidenceLabel, explanation }) => ({
            ...stepRef,
            field: proofField,
            label: short(evidenceLabel),
            explanation: short(explanation),
          })),
      };
      break;
    }
    case 'field': {
      if (flow && selected?.entityId !== target.entityId) unavailable();
      focusField = target.fieldName;
      const derivation = graph.derivationRule(
        target.entityId,
        target.fieldName,
      );
      if (target.engineering && mode !== 'R') {
        if (target.challenge) unavailable();
        if (!canWrite) throw Error('review.write_not_authorized');
        if (!selected) unavailable();
        const attribute =
          graph.attribute(target.entityId, target.fieldName) ?? unavailable();
        const { entityId, fieldName } = target;
        if (target.engineering === 'edit_derivation') {
          if (!derivation) unavailable();
          engineering = {
            operation: target.engineering,
            entityId,
            fieldName,
            ruleId: derivation.id,
          };
        } else {
          if (
            derivation ||
            (target.engineering === 'restore_derivation' &&
              attribute.source?.kind !== 'fact')
          )
            unavailable();
          engineering = { operation: target.engineering, entityId, fieldName };
        }
        intent = 'engineer_field';
      } else if (target.challenge) {
        if (!canWrite) throw Error('review.write_not_authorized');
        if (!flow || !selected) unavailable();
        intent = 'challenge_field';
        dispute = {
          flowId: flow.flowId,
          stepRef: selected.ref,
          fieldTarget: {
            targetStepRef: {
              storyId: flow.flowId,
              stepId:
                selected.storyId === flow.flowId &&
                readReview().target(flow.flowId, selected.stepId)?.ref ===
                  selected.ref
                  ? selected.stepId
                  : selected.ref,
            },
            fieldName: target.fieldName,
          },
        };
      } else if (canWrite && selected) {
        bindOccurrence(selected, true);
        intent = 'draft';
        comments = [
          {
            storyId: selected.storyId,
            stepId: selected.stepId,
            fieldName: target.fieldName,
          },
        ];
      }
      const rules = graph.rulesAffecting(target.entityId).map(({ id }) => id);
      if (derivation) rules.unshift(derivation.id);
      detail = {
        kind: target.kind,
        object: entity(target.entityId),
        field: field(target.entityId, target.fieldName, selected),
        ...(engineering && { engineering: engineering.operation }),
        rules: ruleLabels(rules),
      };
      break;
    }
    case 'entity':
      if (canWrite) intent = 'draft';
      if (selected && selected.entityId !== target.id) unavailable();
      if (
        !selected &&
        flow &&
        !flow.steps.some(({ entityId }) => entityId === target.id)
      )
        unavailable();
      detail = {
        kind: target.kind,
        object: entity(target.id),
        rules: ruleLabels(graph.rulesAffecting(target.id).map(({ id }) => id)),
      };
      break;
    case 'relationship': {
      if (canWrite) intent = 'draft';
      const edge = graph.getRelationship(target.id) ?? unavailable();
      const touches = ({ entityId }: FlowStepTrace) =>
        entityId === edge.sourceRef || entityId === edge.targetRef;
      if (flow && !(selected ? touches(selected) : flow.steps.some(touches)))
        unavailable();
      detail = {
        kind: target.kind,
        id: edge.id,
        label: short(edge.label),
        relation: edge.kind,
        source: entity(edge.sourceRef),
        target: entity(edge.targetRef),
        rules: ruleLabels(edge.breachRuleRef ? [edge.breachRuleRef] : []),
      };
      break;
    }
    case 'comments': {
      if (!flow) unavailable();
      if (canWrite) intent = 'apply_comments';
      const items = target.comments.map((comment) => {
        const step = uniqueOccurrence(
          comment.storyId,
          comment.stepId,
          comment.stepRef,
        );
        bindOccurrence(step, true);
        return {
          step,
          comment: comment.comment,
          field:
            comment.fieldName === undefined
              ? undefined
              : field(step.entityId, comment.fieldName, step),
        };
      });
      if (canWrite)
        comments = items.map(({ step, field }) => ({
          storyId: step.storyId,
          stepId: step.stepId,
          fieldName: field ? field.name : undefined,
        }));
      detail = {
        kind: target.kind,
        comments: items.map(({ step, comment, field }) => ({
          comment,
          step: briefStep(step),
          ...(field && { field }),
        })),
      };
      break;
    }
    case 'variation':
    case 'comparison': {
      if (!flow || !index) unavailable();
      const { comparisonFlowId, comparisonStepRef } = target;
      if (
        target.kind === 'variation' &&
        !!comparisonFlowId !== !!comparisonStepRef
      )
        unavailable();
      const comparison =
        comparisonFlowId &&
        index.flows.find(({ flowId }) => flowId === comparisonFlowId);
      const comparisonStep =
        comparisonStepRef &&
        ((comparison && selectedOccurrence(comparison, comparisonStepRef)) ||
          unavailable());
      const hasChangePoint = !!(selected || comparisonStep);
      const resolved = resolveEvolutionContext(
        document,
        flow.flowId,
        comparisonFlowId
          ? {
              kind: 'comparison',
              comparisonFlowId,
              variationKind: target.variationKind,
            }
          : target,
        index,
        hasChangePoint
          ? {
              baselineStepRef: selected?.ref,
              comparisonStepRef: comparisonStep
                ? comparisonStep.ref
                : undefined,
            }
          : undefined,
      );
      if (canWrite && (target.kind === 'variation' || target.variationKind)) {
        intent = 'draft';
        evolution = resolved;
      }
      if (comparisonStep && comparison && !selected) {
        reviewStep = comparisonStep;
        focusSelection = {
          flowId: comparison.flowId,
          stepRef: comparisonStep.ref,
        };
      }
      const label = (id: string | undefined) =>
        id ? short(graph.getEntity(id)?.label) : undefined;
      const changePointStep = (
        step: FlowStepTrace,
        example: FlowScenarioTrace,
        side: 'baseline' | 'comparison',
      ) => {
        const names = new Set<string>();
        const ruleIds = new Set<string>();
        for (const finding of resolved.selectedFindings ?? []) {
          const anchor = finding[side];
          if (anchor?.stepRef !== step.ref) continue;
          if (
            anchor.attribute &&
            (anchor.attribute === 'asOf' ||
              graph.attribute(step.entityId, anchor.attribute))
          )
            names.add(anchor.attribute);
          if (anchor.ruleId && !graph.hasDuplicateRule(anchor.ruleId))
            ruleIds.add(anchor.ruleId);
        }
        const completionCriteria = resolved.selectedFulfillment?.[side]?.map(
          ({ request, receipt, completionRuleId }) => {
            const rule = completionRuleId && graph.getRule(completionRuleId);
            const confirmation = example.steps.find(
              ({ ref }) => ref === receipt.stepRef,
            );
            return {
              request: label(request.entityId),
              requestStepRef: request.stepRef,
              confirmation: label(receipt.entityId),
              confirmationStepRef: receipt.stepRef,
              confirmationActor: label(confirmation?.actorRef),
              confirmationProvenance: confirmation?.provenance,
              ...(rule && {
                label: short(rule.label),
                description: short(rule.description),
                expression: short(rule.expression),
              }),
            };
          },
        );
        return {
          ...briefStep(step),
          actor: label(step.actorRef),
          recipient: label(step.targetActorRef),
          responsibleRole: label(step.responsibleRoleRef),
          actorInExample: short(step.actorInstanceName),
          recipientInExample: short(step.recipientInstanceName),
          ...(names.size && {
            sampleFields: [...names].map((name) =>
              field(step.entityId, name, step),
            ),
          }),
          ...(completionCriteria?.length && { completionCriteria }),
          ...(ruleIds.size && { differingRules: ruleLabels(ruleIds) }),
        };
      };
      detail = {
        kind: target.kind,
        baseFlowId: resolved.baseFlowId,
        baseStoryId: resolved.baseStoryId,
        variationKind: resolved.variationKind,
        dimensions: resolved.dimensions,
        baselineSteps: flow.steps.slice(0, 8).map(briefStep),
        ...(selected && {
          baselineStep: changePointStep(selected, flow, 'baseline'),
        }),
        ...(comparison && {
          comparisonFlowId: comparison.flowId,
          comparison: briefFlow(comparison),
          comparisonSteps: comparison.steps.slice(0, 8).map(briefStep),
          findings: hasChangePoint
            ? resolved.selectedFindings
            : resolved.findings,
        }),
        ...(comparison &&
          comparisonStep && {
            comparisonStep: changePointStep(
              comparisonStep,
              comparison,
              'comparison',
            ),
          }),
      };
      break;
    }
    case 'gap': {
      if (canWrite) intent = 'draft';
      const objects = target.entityIds.map(entity);
      const onlyObject = (id: string) =>
        objects.length === 1 && objects[0]?.id === id;
      const health = inspectModelHealth(graph).issues.find(
        ({ id, targetNodeId }) => id === target.id && onlyObject(targetNodeId),
      );
      if (health) {
        if (canWrite && health.exception)
          fulfillment = {
            requestId: health.targetNodeId,
            exception: health.exception,
          };
        if (selected && selected.entityId !== health.targetNodeId)
          unavailable();
        if (
          !selected &&
          flow &&
          !flow.steps.some(({ entityId }) => entityId === health.targetNodeId)
        )
          unavailable();
        detail = {
          kind: target.kind,
          id: health.id,
          title: short(health.title),
          question: short(health.question),
          objects,
          ...(health.exception && {
            exception: health.exception,
            contract: short(
              graph.fulfillmentDefinition(health.targetNodeId)?.contract?.label,
            ),
            rules: ruleLabels(
              health.exception.ruleId ? [health.exception.ruleId] : [],
            ),
          }),
        };
        break;
      }
      if (!flow || !index || !selected || !onlyObject(selected.entityId))
        unavailable();
      const { compiled } = projectDraftStoryInputs(
        document,
        resolveWorkspaceConfig(readWorkspaceConfig(root)),
        root,
      );
      const [flowAnalysis] = analyzeStoryFlows(
        document,
        compiled.storyReadiness,
        {
          ...index,
          flows: [flow],
        },
      );
      const slot = flowAnalysis?.gapSlots.find(
        ({ slotId, entityId, stepSequence }) =>
          slotId === target.id &&
          entityId === selected.entityId &&
          stepSequence === selected.sequence,
      );
      const finding = slot
        ? undefined
        : compiled.storyReadiness
            .find(({ storyId }) => storyId === flow.flowId)
            ?.steps.find(({ stepKey }) => stepKey === selected.ref)
            ?.ownGaps.find(
              (gap) =>
                gap.entityId === selected.entityId &&
                `${flow.flowId}-${gap.stepSequence}-${gap.kind}-${gap.fieldName ?? ''}` ===
                  target.id,
            );
      if (!slot && !finding) unavailable();
      bindOccurrence(selected);
      if (canWrite && (slot?.category ?? finding?.category) === 'example')
        intent = 'simulation';
      else if (slot?.category === 'modeling') intent = 'discussion';
      detail = {
        kind: target.kind,
        id: target.id,
        gapKind: slot?.kind ?? finding?.kind,
        title: short(slot?.label),
        problem: short(finding?.message),
        objects,
      };
      break;
    }
  }
  return {
    choice,
    occurrences:
      instanceRefs?.size && flow
        ? { flowId: flow.flowId, stepRefs: [...instanceRefs] }
        : undefined,
    comments,
    dispute,
    engineering,
    fulfillment,
    evolution,
    focusSelection,
    focusField,
    context: {
      revision,
      intent,
      flow: flow && briefFlow(flow),
      selectedStep: reviewStep && briefStep(reviewStep),
      review: detail,
    },
  };
}
