import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { storySources, StorySourceProjectionError } from '@evidence/model-core';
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
  };
}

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
) {
  const lines: SourceLine[] = [];
  let sequence = 0;
  function append(
    story: SystemStory,
    sceneId: string,
    sectionId: string,
    group: string,
    bindings?: Readonly<Record<string, string>>,
  ) {
    for (const step of story.steps) {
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
  > & {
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
  >,
  filter?: { flowId: string; revision: number; refs: ReadonlySet<string> },
) {
  const { set, error } = useMemo(() => {
    try {
      return { set: storySources(state.document) };
    } catch (cause) {
      if (!(cause instanceof StorySourceProjectionError)) throw cause;
      return {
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
  const [favorites, setFavorites] = useState<
    ReadonlyMap<string, 'source' | 'flow'>
  >(() => new Map());
  function toggle(id: string, destination: 'source' | 'flow') {
    setFavorites((previous) => {
      const next = new Map(previous);
      if (next.has(id)) next.delete(id);
      else next.set(id, destination);
      return next;
    });
  }
  const {
    sourceCursor: cursor,
    canvasLens,
    stageView,
    setSourceCursor,
  } = surfaces;
  const engineering = canvasLens === 'engineering';
  const chosen = cursor && byId.get(cursor.id);
  const current =
    stageView.kind !== 'story' || cursor === null
      ? undefined
      : chosen && (engineering || chosen.type === 'business_story')
        ? chosen
        : set.businessStories[0];
  const lines = useMemo(
    () => sourceLines(current, byId, state.graph),
    [current, byId, state.graph],
  );
  const steps = useMemo(
    () => lines.flatMap((line) => line.operation ?? []),
    [lines],
  );
  const requested = cursor && cursor.id === current?.id ? cursor : undefined;
  const selected =
    requested &&
    lines.find((line) =>
      requested.stepRef
        ? line.key === requested.stepRef
        : line.sectionId === requested.sectionId,
    );
  // Keep the occurrence (not just the reused system step) across lenses.
  // Reading is independent of the explicit editing and approval selection.
  const [reading, setReading] = useState<{
    cursor: typeof cursor;
    flowId: string;
    revision: number;
    key?: string;
    fieldName?: string;
  }>();
  const point =
    reading &&
    reading.cursor === cursor &&
    reading.flowId === current?.id &&
    reading.revision === state.persistenceRevision
      ? reading
      : undefined;
  const line = point
    ? lines.find((candidate) => candidate.key === point.key)
    : selected;
  const focused =
    line &&
    filter &&
    filter.flowId === current?.id &&
    filter.revision === state.persistenceRevision &&
    !filter.refs.has(line.key)
      ? undefined
      : line;
  const operation = focused?.operation;
  const savedSteps = useRef(new Map<string, string>());
  useLayoutEffect(() => {
    if (!current) return;
    if (focused && favorites.get(current.id) === 'source')
      savedSteps.current.set(current.id, focused.key);
    else savedSteps.current.delete(current.id);
  }, [current, focused, favorites]);
  const fieldName = point ? point.fieldName : requested?.fieldName;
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
  function focusLine(next?: SourceLine, attribute?: string) {
    if (!current) return;
    setReading({
      cursor,
      flowId: current.id,
      revision: state.persistenceRevision,
      key: next?.key,
      fieldName: attribute,
    });
  }
  const stepRef = selected?.operation?.ref;
  const empty =
    stageView.kind === 'story' &&
    !engineering &&
    !current &&
    cursor !== null &&
    (!!error ||
      set.domainStories.length > 0 ||
      set.fulfillmentStories.length > 0);
  const selection = useMemo(
    () =>
      current ? { flowId: current.id, stepRef } : empty ? null : undefined,
    [current, stepRef, empty],
  );
  const rehearsalSteps = useMemo(() => {
    if (!focused) return steps;
    const boundary = focused.operation?.sequence;
    if (!boundary) return [];
    return steps.map((step) =>
      step.sequence > boundary && step.canOmit
        ? { ...step, canOmit: false }
        : step,
    );
  }, [steps, focused]);
  function navigate(
    next: NonNullable<typeof cursor>,
    fromDelivery: boolean,
    restorePoint?: { key?: string; fieldName?: string },
  ) {
    const { id, sectionId: section, stepRef: ref } = next;
    const source = byId.get(id);
    if (
      !source ||
      (!engineering && !fromDelivery && source.type !== 'business_story')
    )
      return false;
    if (ref || section || restorePoint?.key) {
      const candidates =
        source === current ? lines : sourceLines(source, byId, state.graph);
      if (
        (ref || section) &&
        !candidates.some(
          (line) =>
            (!ref || line.key === ref) &&
            (!section || line.sectionId === section),
        )
      )
        return false;
      if (restorePoint?.key) {
        const original = candidates.find(({ key }) => key === restorePoint.key);
        if (
          !original ||
          (restorePoint.fieldName &&
            (!original.operation ||
              !state.graph.attribute(
                original.operation.entityId,
                restorePoint.fieldName,
              )))
        )
          return false;
      }
    }
    if (fromDelivery) {
      surfaces.closeDeliveryForAction();
      surfaces.showEngineering();
    }
    if (stageView.kind !== 'story') surfaces.exitStageView();
    surfaces.clearStoryLocation();
    state.session.clearSelection();
    setReading(
      restorePoint && {
        ...restorePoint,
        cursor: next,
        flowId: id,
        revision: state.persistenceRevision,
      },
    );
    setSourceCursor(next);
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
  function restore(
    origin: typeof requested,
    flowId: string,
    key?: string,
    fieldName?: string,
  ) {
    if (origin && origin.id !== flowId) return false;
    return navigate(origin ?? { id: flowId }, false, { key, fieldName });
  }
  return {
    set,
    error,
    empty,
    selection,
    focused,
    field,
    sentenceFocus,
    rehearsalSteps,
    focusLine,
    current,
    sectionId: focused?.sectionId,
    stepRef: operation?.ref,
    selected,
    lines,
    steps,
    open,
    restore,
    cursor: requested,
    favorites,
    favoriteStep: (id: string) => savedSteps.current.get(id),
    favorite: !!current && favorites.has(current.id),
    toggleFavorite: () => {
      if (current) toggle(current.id, 'source');
    },
    toggleFlowFavorite: (id: string) => toggle(id, 'flow'),
  };
}
export type SourceStories = ReturnType<typeof useSourceStories>;

export function operationBindings(
  analysis: LiveDeliveryPreview | null,
  source: Source,
  refs: ReadonlyMap<string, string> | undefined,
) {
  const index = new Map<
    string,
    { route: DeliveryReviewRoute; use: Binding }[]
  >();
  if (!analysis || !refs) return index;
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
