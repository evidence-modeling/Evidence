import { useLayoutEffect, useMemo, useRef } from 'react';
import {
  storyExecutionPlan,
  issuanceFacts,
  resourcePrograms,
  selectStoryPlans,
  storyTarget,
  uniqueMatch,
  type StoryExecutionRow,
  type StoryExecutionPlan,
} from '@evidence/model-core';
import { expectedStoryRejectionStatus } from '@evidence/schema';
import type { Story, StoryContent } from '@evidence/schema';
import { storyReadingRows } from '@evidence/desktop-feature-story';
import type {
  DeliveryReviewRoute,
  LiveDeliveryPreview,
} from '@evidence/desktop-contracts/delivery';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorSurfaces } from './useEditorSurfaces';

type Source = Story;
function displayStep({ step, issue }: StoryExecutionRow) {
  if ('operation' in step)
    return step.operation === 'issue' && issue && !step.values
      ? { ...step, values: issue.values }
      : step;
  return {
    ...step,
    operation: 'issue' as const,
    evidenceRef: step.workObjectRef,
  };
}
type Binding = NonNullable<DeliveryReviewRoute['operationUses']>[number];
export interface SourceLine {
  key: string;
  text: string;
  sectionId: string;
  group: string;
  draft?: StoryContent;
  operation?: {
    ref: string;
    sequence: number;
    sceneId: string;
    bindings?: Readonly<Record<string, string>>;
    story: Story;
    step: ReturnType<typeof displayStep>;
    row: StoryExecutionRow;
    actor: string;
    entityId: string;
    label: string;
    canOmit: boolean;
    resolvedBasis?: readonly string[];
  };
}

const noLines: SourceLine[] = [];

function sourceLines(
  plan: StoryExecutionPlan | undefined,
  byId: ReadonlyMap<string, Story>,
  graph: EditorSessionState['graph'],
) {
  if (!plan) return noLines;
  const lines: SourceLine[] = [];
  let sequence = 0;
  for (const entry of storyReadingRows(plan)) {
    const { sectionId, title: group } = entry;
    if ('text' in entry) {
      lines.push({
        key: entry.id,
        text: entry.text,
        sectionId,
        group,
        ...('draft' in entry && { draft: entry.draft }),
      });
      continue;
    }
    const { alias: ref, sceneId, entityRef: entityId, issue } = entry;
    const story = byId.get(entry.storyId)!;
    const step = displayStep(entry);
    const label = graph.getEntity(entityId)?.label ?? '未关联对象';
    const actor = graph.getEntity(entry.actorRef)?.label ?? '未关联角色';
    const text =
      (step.operation === 'issue' && step.narration) ||
      (/^(签署|签订|发起|申请|提交|确认|受理|签发|出具|创建|更新|替换|删除|查询|查阅|读取|列出)$/u.test(
        step.activity,
      )
        ? actor + step.activity + label
        : step.activity);
    lines.push({
      key: ref,
      text,
      sectionId,
      group: issue?.instanceLabel ?? issue?.prerequisiteAlias ?? group,
      operation: {
        row: entry,
        ref,
        sequence: ++sequence,
        sceneId,
        bindings: plan.composite ? entry.bindings : undefined,
        story,
        step,
        actor,
        entityId,
        label,
        canOmit:
          step.operation === 'issue' && !expectedStoryRejectionStatus(step),
        resolvedBasis: issue && entry.basedOn,
      },
    });
  }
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
  const { plans, issueStories, domainStories, root, error } = useMemo(() => {
    try {
      const plans = selectStoryPlans(state.document);
      const roots = selectStoryPlans(state.document, { rootsOnly: true });
      return {
        plans,
        issueStories: issuanceFacts(state.document),
        domainStories: resourcePrograms(state.document),
        root: (
          roots.find(({ source }) => source.composition) ??
          roots.find(({ source }) => source.kind === 'primary') ??
          roots[0] ??
          plans[0]
        )?.source,
      };
    } catch (cause) {
      if (!(cause instanceof Error)) throw cause;
      return {
        plans: [],
        issueStories: [],
        domainStories: [],
        error: cause.message,
      };
    }
  }, [state.document]);
  const byId = useMemo(
    () => new Map(plans.map(({ source }) => [source.id, source])),
    [plans],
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
    graphId && graphFlow?.source !== 'structural'
      ? byId.get(graphId)
      : undefined;
  const chosen = cursor && byId.get(cursor.id);
  const candidate =
    stageView.kind === 'domain_zoom'
      ? undefined
      : graphTarget
        ? graphSource
        : chosen || root;
  const plan = useMemo(
    () =>
      candidate ? storyExecutionPlan(state.document, candidate.id) : undefined,
    [candidate, state.document],
  );
  const expanded = useMemo(
    () => sourceLines(plan, byId, state.graph),
    [plan, byId, state.graph],
  );
  const graphCursor = useMemo<NonNullable<typeof cursor> | undefined>(() => {
    if (!graphSource) return;
    const id = graphSource.id;
    if (location?.storyOnly) return { id };
    const ref =
      location?.stepKey ??
      graphFlow?.steps.find(({ sequence }) => sequence === activeFlowStep)?.ref;
    if (!ref) return activeFlowStep == null ? { id } : undefined;
    const target = uniqueMatch(
      expanded.filter((line) =>
        line.draft ? line.key === ref : line.operation?.row.ref === ref,
      ),
    );
    if (!target) return;
    const fieldName = location?.fieldName;
    if (
      fieldName &&
      (!target.operation ||
        !state.graph.attribute(target.operation.entityId, fieldName))
    )
      return;
    return { id, sectionId: target.sectionId, stepRef: target.key, fieldName };
  }, [graphSource, graphFlow, activeFlowStep, location, expanded, state.graph]);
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
  // A new snapshot can reuse the same authored object but not the same plan.
  const positions = useRef(new WeakMap<StoryExecutionPlan, string>());
  useLayoutEffect(() => {
    if (!plan || !current) return;
    if (line) positions.current.set(plan, line.key);
    else positions.current.delete(plan);
  }, [plan, current, line]);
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
    const key =
      flow && ref
        ? storyTarget(state.document, source.id, ref)?.ref
        : undefined;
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
    if (!source) return false;
    if (stepRef || sectionId || fieldName) {
      const candidates =
        source === current
          ? lines
          : sourceLines(
              storyExecutionPlan(state.document, source.id),
              byId,
              state.graph,
            );
      const row = stepRef && storyTarget(state.document, id, stepRef);
      const matches = candidates.filter(
        (line) =>
          (!stepRef ||
            (row
              ? line.operation?.row === row
              : !line.operation && line.key === stepRef)) &&
          (!sectionId || line.sectionId === sectionId),
      );
      const target = stepRef ? uniqueMatch(matches) : matches[0];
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
    const saved = storyExecutionPlan(state.document, id);
    const previous = saved && positions.current.get(saved);
    const branch =
      source.kind === 'breach_branch'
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
    plans,
    issueStories,
    domainStories,
    byId,
    plan,
    graphBacked: plan?.route === 'graph',
    error: plan?.diagnostics[0]?.message ?? error,
    empty,
    selection,
    focused,
    field,
    sentenceFocus,
    focusLine,
    current,
    sectionId: focused?.sectionId,
    stepRef,
    executionRef: operation?.row.ref,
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
  const aliases = new Map<string, string>();
  for (const [alias, key] of refs) aliases.set(key, alias);
  for (const route of analysis.reviewRoutes) {
    for (const use of route.operationUses ?? []) {
      if (!use.instanceId?.startsWith(source.id + '/')) continue;
      const key = use.instanceId.slice(source.id.length + 1);
      const ref = aliases.get(use.instanceId) ?? aliases.get(key);
      if (!ref) continue;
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
  return index;
}
