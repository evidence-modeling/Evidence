import { useMemo, useState } from 'react';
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
  state: EditorSessionState,
  surfaces: EditorSurfaces,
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
  // A temporary reading point must never move the editing or approval scope.
  const [reading, setReading] = useState<{
    cursor: typeof cursor;
    line?: SourceLine;
  }>();
  const focused =
    !engineering &&
    reading &&
    reading.cursor === cursor &&
    (!reading.line || lines.includes(reading.line))
      ? reading.line
      : selected;
  const sectionId = focused?.sectionId;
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
  const boundary =
    focused?.operation?.sequence ?? selected?.operation?.sequence;
  const rehearsalSteps = useMemo(
    () =>
      boundary
        ? steps.map((step) =>
            step.sequence > boundary && step.canOmit
              ? { ...step, canOmit: false }
              : step,
          )
        : steps,
    [steps, boundary],
  );
  function open(
    id: string,
    section?: string,
    ref?: string,
    fromDelivery = false,
  ) {
    const source = byId.get(id);
    if (
      !source ||
      (!engineering && !fromDelivery && source.type !== 'business_story')
    )
      return false;
    if (ref || section) {
      const candidates =
        source === current ? lines : sourceLines(source, byId, state.graph);
      if (
        !candidates.some(
          (line) =>
            (!ref || line.key === ref) &&
            (!section || line.sectionId === section),
        )
      )
        return false;
    }
    if (fromDelivery) {
      surfaces.closeDeliveryForAction();
      surfaces.showEngineering();
    }
    if (stageView.kind !== 'story') surfaces.exitStageView();
    surfaces.clearStoryLocation();
    state.session.clearSelection();
    setReading(undefined);
    setSourceCursor({ id, sectionId: section, stepRef: ref });
    return true;
  }
  return {
    set,
    error,
    empty,
    selection,
    focused,
    rehearsalSteps,
    focusLine: (line?: SourceLine) => setReading({ cursor, line }),
    current,
    sectionId,
    stepRef,
    selected,
    lines,
    steps,
    open,
    cursor: requested,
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
