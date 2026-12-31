import { useLayoutEffect, useMemo, useRef } from 'react';
import {
  storyExecutionPlan,
  storyExecutionRef,
  storyExecutionIndex,
  uniqueMatch,
  type FlowScenarioTrace,
  type StoryExecutionPlan,
} from '@evidence/model-core';
import { expectedStoryRejectionStatus } from '@evidence/schema';
import type {
  BusinessStory,
  DomainStory,
  FulfillmentStory,
  StorySet,
} from '@evidence/schema';
import type {
  DeliveryReviewRoute,
  LiveDeliveryPreview,
} from '@evidence/desktop-contracts/delivery';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorSurfaces } from './useEditorSurfaces';

type SystemStory = DomainStory | FulfillmentStory;
type Source = BusinessStory | SystemStory;
type Step = SystemStory['steps'][number];
type Binding = NonNullable<DeliveryReviewRoute['operationUses']>[number];
export interface SourceLine {
  key: string;
  text: string;
  sectionId: string;
  group: string;
  operation?: {
    ref: string;
    sequence: number;
    sceneId: string;
    bindings?: Readonly<Record<string, string>>;
    story: SystemStory;
    step: Step;
    actor: string;
    entityId: string;
    label: string;
    canOmit: boolean;
    resolvedBasis?: readonly string[];
  };
}

const noLines: SourceLine[] = [];

function indexStories(set: StorySet) {
  const byId = new Map<string, Source>();
  for (const group of [
    set.businessStories,
    set.domainStories,
    set.fulfillmentStories,
  ])
    for (const story of group) byId.set(story.id, story);
  return byId;
}

function sourceLines(
  source: Source | undefined,
  byId: ReadonlyMap<string, Source>,
  graph: EditorSessionState['graph'],
  trace?: FlowScenarioTrace,
  plan?: StoryExecutionPlan,
) {
  const lines: SourceLine[] = [];
  let sequence = 0;
  function append(
    story: SystemStory,
    sceneId: string,
    sectionId: string,
    group: string,
    bindings?: Readonly<Record<string, string>>,
    steps: readonly Step[] = story.steps,
  ) {
    for (const step of steps) {
      const entityId = 'entityRef' in step ? step.entityRef : step.evidenceRef;
      const label = graph.getEntity(entityId)?.label ?? '未关联对象';
      const actor = graph.getEntity(step.actorRef)?.label ?? '未关联角色';
      const ref = `${sceneId}#${step.id}`;
      const text =
        (step.operation === 'issue' && step.narration) ||
        (/^(签署|签订|发起|申请|提交|确认|受理|签发|出具|创建|更新|替换|删除|查询|查阅|读取|列出)$/u.test(
          step.activity,
        )
          ? `${actor}${step.activity}${label}`
          : step.activity);
      lines.push({
        key: ref,
        text,
        sectionId,
        group,
        operation: {
          ref,
          sequence: ++sequence,
          sceneId,
          bindings,
          story,
          step,
          actor,
          entityId,
          label,
          canOmit:
            step.operation === 'issue' && !expectedStoryRejectionStatus(step),
        },
      });
    }
  }
  // A generated presentation names only its root. Expand hidden calls in
  // execution order; keep the root slot's public key for returned evidence.
  if (
    source &&
    trace?.source === 'authored' &&
    plan?.route === 'graph' &&
    trace.steps.some((s) => s.origin !== 'local')
  ) {
    const root =
      source.type === 'business_story'
        ? source.assembly?.rootStoryRef
        : source.id;
    if (source.type === 'business_story')
      for (const scene of source.scenes) {
        if (scene.kind !== 'domain') continue;
        const target = byId.get(scene.storyRef);
        if (target?.type === 'domain_story')
          append(
            target,
            scene.id,
            scene.sectionId,
            scene.title,
            scene.bindings,
          );
      }
    const slots = new Map<string, string>();
    const definition = root && byId.get(root);
    if (
      source.type === 'business_story' &&
      definition &&
      definition.type !== 'business_story'
    ) {
      for (const step of definition.steps)
        slots.set(storyExecutionRef(plan, 'root#' + step.id), step.id);
    }
    const keys = new Map<string, string>();
    for (const fact of trace.steps) {
      const owner = byId.get(fact.storyId);
      if (owner?.type !== 'fulfillment_story') continue;
      const step = owner.steps.find((s) => s.id === fact.stepId);
      if (!step || step.operation !== 'issue') continue;
      const slot = slots.get(fact.ref);
      const sceneId = slot
        ? 'root'
        : fact.ref.slice(0, fact.ref.lastIndexOf('#'));
      const group = slot
        ? source.title
        : (fact.instanceLabel ?? fact.prerequisiteAlias ?? owner.title);
      append(owner, sceneId, sceneId, group, undefined, [
        {
          ...step,
          activity: fact.activity,
          values: fact.values,
          asOf: fact.asOf,
          narration: fact.narration,
        },
      ]);
      const line = lines.at(-1)!;
      const op = line.operation!;
      if (slot) line.key = op.ref = 'root#' + slot;
      op.resolvedBasis = fact.basedOn.map((ref) => keys.get(ref) ?? ref);
      keys.set(fact.ref, line.key);
    }
    return lines;
  }
  if (source?.type === 'business_story') {
    for (const scene of source.scenes) {
      const { id, sectionId, title: group } = scene;
      if (scene.kind === 'narrative')
        lines.push({ key: id, text: scene.text, sectionId, group });
      else {
        const story = byId.get(scene.storyRef);
        if (story && story.type !== 'business_story')
          append(story, id, sectionId, group, scene.bindings);
        else
          lines.push({
            key: id,
            text: '此幕引用的故事不存在，请核对来源。',
            sectionId,
            group,
          });
      }
    }
  } else if (source) append(source, source.id, source.id, source.title);
  return lines;
}

export function useSourceStories(
  state: Pick<
    EditorSessionState,
    'document' | 'graph' | 'persistenceRevision'
  > &
    Partial<Pick<EditorSessionState, 'flows'>> & {
      session: Pick<EditorSessionState['session'], 'clearSelection'>;
    },
  surfaces: Pick<
    EditorSurfaces,
    | 'sourceCursor'
    | 'canvasLens'
    | 'stageView'
    | 'setSourceCursor'
    | 'closeDeliveryForAction'
    | 'showEngineering'
    | 'exitStageView'
    | 'clearStoryLocation'
  > &
    Partial<
      Pick<EditorSurfaces, 'storyLocation' | 'activeFlowStep' | 'selectFlow'>
    >,
  filter?: { flowId: string; revision: number; refs: ReadonlySet<string> },
) {
  const { set, issueStories, domainStories, generated, error } = useMemo(() => {
    try {
      const index = storyExecutionIndex(state.document);
      return {
        set: index.sources,
        issueStories: index.issueStories,
        domainStories: index.domainStories,
        generated: new Set(index.generated),
      };
    } catch (cause) {
      if (!(cause instanceof Error)) throw cause;
      return {
        issueStories: [],
        domainStories: [],
        generated: new Set<string>(),
        set: {
          businessStories: [],
          domainStories: [],
          fulfillmentStories: [],
        } as StorySet,
        error: cause.message,
      };
    }
  }, [state.document]);
  const byId = useMemo(() => indexStories(set), [set]);
  const glossarySet = useMemo(() => {
    if (!generated.size) return set;
    return {
      businessStories: set.businessStories,
      domainStories: set.domainStories.filter(({ id }) => !generated.has(id)),
      fulfillmentStories: set.fulfillmentStories.filter(
        ({ id }) => !generated.has(id),
      ),
    };
  }, [set, generated]);
  // Inline operations still need their compiled targets when expanding calls.
  // Only the authored roots can own a cursor.
  const root = useMemo(
    () =>
      set.businessStories.find(({ id }) => !generated.has(id)) ??
      set.fulfillmentStories.find(
        ({ id, kind }) => kind === 'primary' && !generated.has(id),
      ) ??
      set.fulfillmentStories.find(({ id }) => !generated.has(id)) ??
      set.domainStories.find(({ id }) => !generated.has(id)),
    [set, generated],
  );
  const {
    sourceCursor: cursor,
    stageView,
    setSourceCursor,
    storyLocation,
    activeFlowStep,
  } = surfaces;
  // Initial graph auto-selection is only a fallback. An explicit deep link
  // (including one arriving before the first source choice) has a real target.
  const graphTarget =
    cursor === null ||
    (cursor === undefined &&
      !!storyLocation &&
      !storyLocation.storyOnly &&
      !!storyLocation.stepKey);
  const graphId =
    stageView.kind === 'story' && graphTarget ? stageView.flowId : null;
  const location =
    graphId && storyLocation?.flowId === graphId ? storyLocation : undefined;
  const graphFlow = graphId
    ? state.flows?.find(({ flowId }) => flowId === graphId)
    : undefined;
  // A review or diagnostic jump selects the same authored occurrence as the rail.
  const graphSource =
    graphId && graphFlow?.source !== 'structural' && !generated.has(graphId)
      ? byId.get(graphId)
      : undefined;
  const chosen = cursor && !generated.has(cursor.id) && byId.get(cursor.id);
  const candidate =
    stageView.kind === 'domain_zoom'
      ? undefined
      : graphTarget
        ? graphSource
        : chosen || root;
  const plan = useMemo(
    () =>
      candidate
        ? storyExecutionPlan(state.document, candidate.id, set)
        : undefined,
    [candidate, state.document, set],
  );
  const expanded = useMemo(
    () =>
      sourceLines(
        candidate,
        byId,
        state.graph,
        state.flows?.find((flow) => flow.flowId === candidate?.id),
        plan,
      ),
    [candidate, byId, state.graph, state.flows, plan],
  );
  const graphCursor = useMemo<NonNullable<typeof cursor> | undefined>(() => {
    if (!graphSource) return;
    const id = graphSource.id;
    if (location?.storyOnly) return { id };
    const ref =
      location?.stepKey ??
      graphFlow?.steps.find(({ sequence }) => sequence === activeFlowStep)?.ref;
    if (!ref) return activeFlowStep == null ? { id } : undefined;
    const target =
      expanded.find((line) => line.key === ref) ??
      (plan &&
        uniqueMatch(
          expanded.filter(
            (line) =>
              line.operation && storyExecutionRef(plan, line.key) === ref,
          ),
        ));
    if (!target) return;
    const fieldName = location?.fieldName;
    if (
      fieldName &&
      (!target.operation ||
        !state.graph.attribute(target.operation.entityId, fieldName))
    )
      return;
    return { id, sectionId: target.sectionId, stepRef: target.key, fieldName };
  }, [
    graphSource,
    graphFlow,
    activeFlowStep,
    location,
    expanded,
    plan,
    state.graph,
  ]);
  const current = graphSource && !graphCursor ? undefined : candidate;
  const lines = current ? expanded : noLines;
  const steps = useMemo(
    () => lines.flatMap((line) => line.operation ?? []),
    [lines],
  );
  const requested = cursor && cursor.id === current?.id ? cursor : graphCursor;
  const line =
    requested &&
    lines.find((line) =>
      requested.stepRef
        ? line.key === requested.stepRef
        : line.sectionId === requested.sectionId,
    );
  const focused =
    line &&
    filter &&
    filter.flowId === current?.id &&
    filter.revision === state.persistenceRevision &&
    !filter.refs.has(line.key)
      ? undefined
      : line;
  const operation = focused?.operation;
  // Remember a position, not a second selection. The projected source object
  // changes with the document, so a new revision never inherits stale keys.
  const positions = useRef(new WeakMap<Source, string>());
  useLayoutEffect(() => {
    if (!current) return;
    if (line) positions.current.set(current, line.key);
    else positions.current.delete(current);
  }, [current, line]);
  const fieldName = requested?.fieldName;
  const field =
    operation && fieldName
      ? state.graph.attribute(operation.entityId, fieldName)
      : undefined;
  const sentenceFocus = current &&
    focused && {
      flowId: current.id,
      stepRef: operation?.ref,
      text: focused.text,
      fieldLabel: field?.label,
      fieldName: field?.name,
    };
  // Commit both positions in the user action. A graph change clears the source
  // cursor, so write the occurrence (including its field) last in the same batch.
  function selectSource(
    source: Source,
    next: NonNullable<typeof cursor>,
    clearSelection: boolean,
  ) {
    const flow = state.flows?.find(
      (flow) => flow.flowId === source.id && flow.source === 'authored',
    );
    const ref = next.stepRef;
    const execution =
      flow && ref && source.type === 'business_story' && source.assembly
        ? source === current
          ? plan
          : storyExecutionPlan(state.document, source.id, set)
        : undefined;
    const key = execution && ref ? storyExecutionRef(execution, ref) : ref;
    const sequence =
      key && flow
        ? (uniqueMatch(flow.steps.filter((step) => step.ref === key))
            ?.sequence ?? null)
        : null;
    if (
      flow &&
      surfaces.selectFlow &&
      (stageView.kind !== 'story' ||
        stageView.flowId !== source.id ||
        activeFlowStep !== sequence)
    ) {
      surfaces.selectFlow(source.id, sequence);
    } else {
      if (stageView.kind !== 'story') surfaces.exitStageView();
      surfaces.clearStoryLocation();
      if (clearSelection) state.session.clearSelection();
    }
    setSourceCursor(next);
  }
  function focusLine(next?: SourceLine, attribute?: string) {
    if (!current) return;
    selectSource(
      current,
      {
        id: current.id,
        sectionId: next?.sectionId,
        stepRef: next?.key,
        fieldName: attribute,
      },
      false,
    );
  }
  const stepRef = operation?.ref;
  const empty = stageView.kind === 'story' && cursor !== null && !!error;
  const selection = useMemo(
    () =>
      current ? { flowId: current.id, stepRef } : empty ? null : undefined,
    [current, stepRef, empty],
  );
  function navigate(next: NonNullable<typeof cursor>, fromDelivery: boolean) {
    const { id, sectionId, stepRef, fieldName } = next;
    const source = byId.get(id);
    if (!source || generated.has(id)) return false;
    if (stepRef || sectionId || fieldName) {
      const candidates =
        source === current
          ? lines
          : sourceLines(
              source,
              byId,
              state.graph,
              state.flows?.find((flow) => flow.flowId === source.id),
              storyExecutionPlan(state.document, source.id, set),
            );
      const target = candidates.find(
        (line) =>
          (!stepRef || line.key === stepRef) &&
          (!sectionId || line.sectionId === sectionId),
      );
      if (
        !target ||
        (fieldName &&
          (!target.operation ||
            !state.graph.attribute(target.operation.entityId, fieldName)))
      )
        return false;
      next = {
        id,
        sectionId: target.sectionId,
        stepRef: target.key,
        fieldName,
      };
    }
    if (fromDelivery) {
      surfaces.closeDeliveryForAction();
      surfaces.showEngineering();
    }
    selectSource(source, next, true);
    return true;
  }
  function open(
    id: string,
    sectionId?: string,
    stepRef?: string,
    fromDelivery = false,
    fieldName?: string,
  ) {
    return navigate({ id, sectionId, stepRef, fieldName }, fromDelivery);
  }
  function reopen(id: string) {
    const source = byId.get(id);
    if (!source) return false;
    const previous = positions.current.get(source);
    const branch =
      source.type === 'fulfillment_story' && source.kind === 'breach_branch'
        ? state.flows
            ?.find((flow) => flow.flowId === id)
            ?.steps.find((step) => step.origin === 'local')?.ref
        : undefined;
    return open(id, undefined, previous ?? branch);
  }
  function restore(
    origin: typeof requested,
    flowId: string,
    key?: string,
    fieldName?: string,
  ) {
    if (origin && origin.id !== flowId) return false;
    return navigate(
      key
        ? { id: flowId, stepRef: key, fieldName }
        : (origin ?? { id: flowId }),
      false,
    );
  }
  return {
    set,
    issueStories,
    domainStories,
    glossarySet,
    byId,
    generated,
    plan,
    graphBacked: plan?.route === 'graph',
    error,
    empty,
    selection,
    focused,
    field,
    sentenceFocus,
    focusLine,
    current,
    sectionId: focused?.sectionId,
    stepRef,
    executionRef: stepRef && plan ? storyExecutionRef(plan, stepRef) : stepRef,
    selected: focused,
    lines,
    steps,
    open,
    reopen,
    restore,
    cursor: requested,
  };
}
export type SourceStories = ReturnType<typeof useSourceStories>;

export function operationBindings(
  analysis: LiveDeliveryPreview | null,
  source: Source | undefined,
  refs: ReadonlyMap<string, string> | undefined,
) {
  const index = new Map<
    string,
    { route: DeliveryReviewRoute; use: Binding }[]
  >();
  if (!analysis || !source || !refs) return index;
  for (const route of analysis.reviewRoutes) {
    for (const use of route.operationUses ?? []) {
      const business = source.type === 'business_story';
      if ((business ? use.businessStoryId : use.storyId) !== source.id)
        continue;
      const ref = `${business ? use.sceneId : use.storyId}#${use.stepId}`;
      const matches = index.get(ref);
      if (!matches) index.set(ref, [{ route, use }]);
      else if (
        !matches.some(
          (item) =>
            item.route.id === route.id && item.use.origin === use.origin,
        )
      )
        matches.push({ route, use });
    }
  }
  if (
    source.type === 'business_story' &&
    source.assembly?.roleBindings?.length
  ) {
    const flow = analysis.storyFlows.find((flow) => flow.storyId === source.id);
    for (const call of flow?.steps ?? []) {
      const slot = call.callStack?.[0]?.slotStepId;
      if (!slot || refs.get(`root#${slot}`) !== call.ref) continue;
      const route = analysis.reviewRoutes.find(
        (route) => route.id === call.routeId,
      );
      const use = route?.operationUses?.find(
        (use) =>
          use.origin === 'explicit' &&
          use.storyId === call.storyId &&
          use.stepId === call.stepId,
      );
      if (route && use) index.set(`root#${slot}`, [{ route, use }]);
    }
  }
  return index;
}
