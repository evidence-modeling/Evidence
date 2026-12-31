import {
  isStoryEvidenceSlot,
  projectStoryFacts,
  storyProjectionStepKey,
  uniqueMatch,
  type DocumentCardField,
  type FlowScenarioTrace,
  type StoryReceiptSource,
  type StoryScene,
} from '@evidence/model-core';
import {
  canonicalStepRef,
  expectedStoryRejectionStatus,
  groupDefinedBy,
  isEvidenceEntity,
  type BusinessStory,
} from '@evidence/schema';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { SourceLine, SourceStories } from './useSourceStories';

type Operation = NonNullable<SourceLine['operation']>;
type ResolveScene = (operation: Operation) => StoryScene | undefined;
type TimelineState = Pick<EditorSessionState, 'flows' | 'graph' | 'document'>;

function project(
  flow: FlowScenarioTrace,
  state: TimelineState,
  assembly?: BusinessStory['assembly'],
): ResolveScene {
  // An expected failure is not a receipt, including as the basis of another step.
  const steps = flow.steps.filter(
    (step) => !expectedStoryRejectionStatus({ expect: step.derivedAssertions }),
  );
  const { scenes } = projectStoryFacts(
    steps.length === flow.steps.length ? flow : { ...flow, steps },
    state.document,
    true,
  );
  const byRef = groupDefinedBy(scenes, storyProjectionStepKey);
  const returns = new Map<string, StoryScene>();
  if (assembly) {
    const root = assembly.rootStoryRef;
    for (const binding of assembly.roleBindings ?? []) {
      const slot = canonicalStepRef(root, binding.slotStepRef);
      const returned = uniqueMatch(
        steps.filter(({ storyId, stepId, callStack }) => {
          const call = callStack?.[0];
          return (
            callStack?.length === 1 &&
            call?.parentStoryId === root &&
            canonicalStepRef(root, call.slotStepId) === slot &&
            storyId === binding.providerStoryId &&
            stepId === binding.returnStepId
          );
        }),
      );
      const scene = returned && uniqueMatch(byRef.get(returned.ref));
      if (scene) returns.set(slot, scene);
    }
  }
  return ({
    story,
    step,
    entityId,
    sceneId,
    resolvedBasis,
    ref: occurrence,
  }) => {
    if (resolvedBasis) {
      const match =
        uniqueMatch(byRef.get(occurrence)) ??
        (assembly && sceneId === 'root'
          ? (returns.get(
              canonicalStepRef(assembly.rootStoryRef, occurrence.slice(5)),
            ) ??
            uniqueMatch(
              byRef.get(canonicalStepRef(assembly.rootStoryRef, step.id)),
            ))
          : undefined);
      return match?.storyId === story.id &&
        match.stepId === step.id &&
        match.activity.workObject.entityId === entityId
        ? match
        : undefined;
    }
    const ref = canonicalStepRef(story.id, step.id);
    const entity = state.graph.getEntity(entityId);
    if (isStoryEvidenceSlot(entity)) {
      const scene = returns.get(ref);
      if (
        scene?.activity.workObject.playedRoles.some(
          ({ roleId }) => roleId === entityId,
        )
      )
        return scene;
      return;
    }
    if (!isEvidenceEntity(entity)) return;
    const key =
      assembly && story.id !== assembly.rootStoryRef
        ? canonicalStepRef(sceneId, step.id)
        : ref;
    const scene = uniqueMatch(byRef.get(key));
    if (
      scene?.storyId === story.id &&
      scene.stepId === step.id &&
      scene.activity.workObject.entityId === entityId &&
      scene.activity.workObject.entityKind === entity.kind
    )
      return scene;
    return undefined;
  };
}

// A projection may include hidden prerequisites and omit queries. Translate links
// in the same occurrence as the card, never by a global step id or ordinal offset.
function occurrenceScene(
  scene: StoryScene,
  operation: Operation,
  byIndex: ReadonlyMap<number, Operation>,
  byRef: ReadonlyMap<string, Operation>,
): StoryScene {
  const { sequence, ref } = operation;
  const { activity, documentCard } = scene;
  const source = <T extends StoryReceiptSource>(value: T) => {
    const target = value.receiptRef && byRef.get(value.receiptRef);
    return target ? { ...value, receiptRef: target.ref } : value;
  };
  const field = (value: DocumentCardField): DocumentCardField => {
    if (!value.source && !value.trail && !value.derivation) return value;
    return {
      ...value,
      source: value.source && source(value.source),
      trail: value.trail?.map((hop) =>
        hop.stepIndex === undefined
          ? hop
          : { ...hop, stepIndex: byIndex.get(hop.stepIndex)?.sequence },
      ),
      derivation: value.derivation && {
        ...value.derivation,
        operands: value.derivation.operands.map((operand) =>
          operand.source
            ? { ...operand, source: source(operand.source) }
            : operand,
        ),
      },
    };
  };
  return {
    ...scene,
    stepRef: ref,
    stepIndex: sequence,
    localStepIndex: sequence,
    activity: activity.fulfillment
      ? {
          ...activity,
          fulfillment: {
            ...activity.fulfillment,
            requests: activity.fulfillment.requests.flatMap((request) => {
              const target = byIndex.get(request.stepIndex);
              return target ? [{ ...request, stepIndex: target.sequence }] : [];
            }),
          },
        }
      : activity,
    prerequisites: scene.prerequisites.flatMap((prior) => {
      const target = byIndex.get(prior.previousStepIndex);
      if (!target) return [];
      return [
        {
          ...prior,
          previousStepIndex: target.sequence,
          previousLocalIndex: target.sequence,
        },
      ];
    }),
    gapSlots: scene.gapSlots?.map((gap) => ({
      ...gap,
      stepSequence: sequence,
    })),
    documentCard: {
      ...documentCard,
      sources: documentCard.sources?.map(source),
      submittedFields: documentCard.submittedFields.map(field),
      systemFields: documentCard.systemFields.map(field),
    },
  };
}

export function sourceTimeline(
  { current, lines }: Pick<SourceStories, 'current' | 'lines'>,
  state: TimelineState,
): ReadonlyMap<string, StoryScene> {
  const result = new Map<string, StoryScene>();
  if (!current || current.type === 'domain_story') return result;
  const assembly =
    current.type === 'business_story' ? current.assembly : undefined;
  if (assembly?.status === 'NEEDS_REBIND') return result;
  const flows = groupDefinedBy(state.flows, (flow) => flow.flowId);
  const projections = new Map<FlowScenarioTrace, ResolveScene>();
  const issues = lines.filter(
    (line): line is SourceLine & { operation: Operation } =>
      line.operation?.story.type === 'fulfillment_story' &&
      line.operation.step.operation === 'issue' &&
      !expectedStoryRejectionStatus(line.operation.step),
  );
  const groups = groupDefinedBy(issues, ({ operation }) =>
    assembly || operation.resolvedBasis ? current.id : operation.sceneId,
  );
  for (const group of groups.values()) {
    const flowId =
      assembly || group[0]!.operation.resolvedBasis
        ? current.id
        : group[0]!.operation.story.id;
    const flow = uniqueMatch(flows.get(flowId));
    if (!flow || flow.source === 'structural' || !!flow.journey !== !!assembly)
      continue;
    let resolve = projections.get(flow);
    if (!resolve) {
      resolve = project(flow, state, assembly);
      projections.set(flow, resolve);
    }
    const byIndex = new Map<number, Operation>();
    const byRef = new Map<string, Operation>();
    for (const { key, operation } of group) {
      const scene = resolve(operation);
      if (!scene) continue;
      result.set(key, scene);
      byIndex.set(scene.stepIndex, operation);
      byRef.set(storyProjectionStepKey(scene), operation);
    }
    for (const { key, operation } of group) {
      const scene = result.get(key);
      if (scene)
        result.set(key, occurrenceScene(scene, operation, byIndex, byRef));
    }
  }
  return result;
}
