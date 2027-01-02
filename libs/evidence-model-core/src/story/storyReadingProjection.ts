import {
  canonicalStepRef,
  groupDefinedBy,
  isEvidenceEntity,
  type DomainModelDocument,
  type Story,
  type StoryContent,
} from '@evidence/schema';
import type { DomainGraph } from '../model/graph.js';
import { uniqueMatch } from '../trace/storyLocations.js';
import type { FlowScenarioTrace } from '../trace/types.js';
import type { StoryExecutionPlan, StoryExecutionRow } from './executionPlan.js';
import { projectStoryFacts } from './flowStoryProjector.js';
import { occurrenceScene } from './occurrenceScene.js';
import {
  expectedStoryRejectionStatus,
  isEvidenceCreation,
} from './operationSemantics.js';
import { storyProjectionStepKey } from './storyProjectionDiff.js';
import type { StoryProjection, StoryScene } from './types.js';

type Draft = {
  draft: StoryContent;
  text: string;
  title: string;
  sectionId: string;
  id: string;
};
type Narrative = StoryExecutionPlan['timeline'][number] & { text: string };

export function* storyReadingRows(
  plan: StoryExecutionPlan,
): Generator<StoryExecutionRow | Narrative | Draft> {
  const { rows, timeline } = plan;
  if (!rows.length && plan.diagnostics.length) {
    for (const scene of plan.source.scenes)
      for (const draft of scene.steps) {
        yield {
          draft,
          sectionId: scene.id,
          title: scene.title,
          id:
            draft.kind === 'operation'
              ? canonicalStepRef(plan.storyId, draft.id)
              : draft.id,
          text:
            draft.kind === 'narrative'
              ? draft.text
              : draft.kind === 'reference'
                ? draft.storyRef
                : draft.activity,
        };
      }
    return;
  }
  if (!timeline.some((entry) => entry.text !== undefined)) {
    yield* rows;
    return;
  }
  const last = new Map<string, number>();
  for (const [i, row] of rows.entries()) {
    last.set(row.sceneId, i);
    last.set(row.alias, i);
  }
  let cursor = 0;
  for (const entry of timeline) {
    if (entry.text !== undefined) yield { ...entry, text: entry.text };
    else {
      const through = last.get(entry.id);
      if (through !== undefined)
        while (cursor <= through) yield rows[cursor++]!;
    }
  }
  while (cursor < rows.length) yield rows[cursor++]!;
}

const operations = {
  create: '创建',
  list: '读取集合',
  read: '读取',
  update: '修改',
  replace: '替换',
  delete: '删除',
};

function displayStep({ step, lineage }: StoryExecutionRow) {
  if ('operation' in step)
    return isEvidenceCreation(step) && lineage && !step.values
      ? { ...step, values: lineage.values }
      : step;
  return {
    ...step,
    operation: 'create' as const,
    evidenceRef: step.objectRef,
  };
}

export interface StoryReadingLine {
  key: string;
  text: string;
  sectionId: string;
  group: string;
  sectionNumber: number;
  subgroup?: string;
  annotation?: string;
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
    verb: string;
    description?: string;
    rejectionStatus?: number;
    evidence: boolean;
    canOmit: boolean;
    resolvedBasis?: readonly string[];
  };
}

const noLines: StoryReadingLine[] = [];

export function storyReadingLines(
  plan: StoryExecutionPlan | undefined,
  byId: ReadonlyMap<string, Story>,
  graph: Pick<DomainGraph, 'getEntity'>,
) {
  if (!plan) return noLines;
  const lines: StoryReadingLine[] = [];
  let sequence = 0;
  const sections = new Map<string, number>();
  const notes = new Map(
    plan.timeline
      .filter((item) => item.group || item.annotation)
      .map((item) => [item.id, item]),
  );
  for (const entry of storyReadingRows(plan)) {
    const { sectionId, title: group } = entry;
    if (!sections.has(sectionId)) sections.set(sectionId, sections.size + 1);
    const sectionNumber = sections.get(sectionId)!;
    if ('text' in entry) {
      const note = 'draft' in entry ? entry.draft : entry;
      lines.push({
        key: entry.id,
        text: entry.text,
        sectionId,
        group,
        sectionNumber,
        subgroup: note.group,
        annotation: note.annotation,
        ...('draft' in entry && { draft: entry.draft }),
      });
      continue;
    }
    const { alias: ref, sceneId, entityRef: entityId, lineage } = entry;
    const story = byId.get(entry.storyId)!;
    const step = displayStep(entry);
    const entity = graph.getEntity(entityId);
    const note = notes.get(ref) ?? notes.get(sceneId);
    const label = entity?.label ?? '未关联对象';
    const actor = graph.getEntity(entry.actorRef)?.label ?? '未关联角色';
    const text =
      (isEvidenceCreation(step) && step.narration) ||
      (/^(签署|签订|发起|申请|提交|确认|受理|出具|创建|更新|替换|删除|查询|查阅|读取|列出)$/u.test(
        step.activity,
      )
        ? actor + step.activity + label
        : step.activity);
    const verb = operations[step.operation];
    const rejectionStatus = expectedStoryRejectionStatus(step);
    lines.push({
      key: ref,
      text,
      sectionId,
      sectionNumber,
      subgroup: note?.group,
      annotation: note?.annotation,
      group: lineage?.instanceLabel ?? lineage?.prerequisiteAlias ?? group,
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
        verb,
        rejectionStatus,
        description: text === actor + verb + label ? undefined : text,
        evidence: entity?.category === 'evidence',
        canOmit: isEvidenceCreation(step) && rejectionStatus === undefined,
        resolvedBasis: lineage && entry.basedOn,
      },
    });
  }
  return lines;
}

type Operation = NonNullable<StoryReadingLine['operation']>;
type TimelineState = {
  flows: readonly FlowScenarioTrace[];
  graph: Pick<DomainGraph, 'getEntity'>;
  document: DomainModelDocument;
};

export function projectStoryReceipts(
  { current, lines }: { current?: Story; lines: readonly StoryReadingLine[] },
  state: TimelineState,
): ReadonlyMap<string, StoryScene> {
  const result = new Map<string, StoryScene>();
  if (!current || current.composition?.status === 'NEEDS_REBIND') return result;
  const flow = uniqueMatch(
    state.flows.filter(({ flowId }) => flowId === current.id),
  );
  if (!flow || flow.source === 'structural') return result;
  const steps = flow.steps.filter(
    (step) => !expectedStoryRejectionStatus({ expect: step.derivedAssertions }),
  );
  const { scenes } = projectStoryFacts(
    steps.length === flow.steps.length ? flow : { ...flow, steps },
    state.document,
    true,
  );
  const byKey = groupDefinedBy(scenes, storyProjectionStepKey);
  const byIndex = new Map<number, Operation>();
  const byRef = new Map<string, Operation>();
  for (const { key, operation, draft } of lines) {
    if (draft?.kind === 'operation' && !expectedStoryRejectionStatus(draft)) {
      const scene = uniqueMatch(byKey.get(key));
      if (
        scene?.storyId === current.id &&
        scene.stepId === draft.id &&
        scene.activity.workObject.entityId === draft.objectRef &&
        isEvidenceEntity(state.graph.getEntity(draft.objectRef))
      )
        result.set(key, scene);
      continue;
    }
    if (!operation || !operation.canOmit) continue;
    const { row } = operation;
    const scene = uniqueMatch(byKey.get(row.ref));
    if (
      !scene ||
      scene.storyId !== row.storyId ||
      scene.stepId !== row.stepId ||
      scene.activity.workObject.entityId !== row.entityRef ||
      !isEvidenceEntity(state.graph.getEntity(row.entityRef))
    )
      continue;
    result.set(key, scene);
    byIndex.set(scene.stepIndex, operation);
    byRef.set(row.ref, operation);
  }
  for (const { key, operation } of lines) {
    const scene = result.get(key);
    if (scene && operation)
      result.set(key, occurrenceScene(scene, operation, byIndex, byRef));
  }
  return result;
}

export interface StoryReadingSource {
  title: string;
  lines: readonly StoryReadingLine[];
  receipts: ReadonlyMap<string, StoryScene>;
  executionRefs: ReadonlyMap<string, string>;
}
export type StoryReadingItem =
  | {
      kind: 'section';
      key: string;
      title: string;
      number?: number;
      alias?: string;
      instanceLabel?: string;
    }
  | {
      kind: 'narrative';
      key: string;
      text: string;
      annotation?: string;
      anchor?: StoryScene;
      line?: StoryReadingLine;
    }
  | {
      kind: 'operation';
      key: string;
      sequence: number;
      annotation?: string;
      reviewable: boolean;
      line?: StoryReadingLine;
      scene?: StoryScene;
    };

type ReadingNotes = NonNullable<StoryProjection['reading']>;
function indexNarratives(steps: ReadingNotes) {
  const after = new Map<string | undefined, ReadingNotes[number][]>();
  const notes = new Map<string, ReadingNotes[number]>();
  let previous: string | undefined;
  for (const step of steps) {
    if (step.text === undefined) {
      previous = step.id;
      notes.set(step.id, step);
      continue;
    }
    const list = after.get(previous);
    if (list) list.push(step);
    else after.set(previous, [step]);
  }
  return { after, notes };
}

export function projectStoryReading(
  projection?: StoryProjection,
  source?: StoryReadingSource,
  filter?: ReadonlySet<string>,
): StoryReadingItem[] {
  const items: StoryReadingItem[] = [];
  let group: string | undefined;
  function add(
    item: Exclude<StoryReadingItem, { kind: 'section' }>,
    subgroup?: string,
  ) {
    if (subgroup && subgroup !== group)
      items.push({
        kind: 'section',
        key: 'group:' + item.key,
        title: subgroup,
      });
    group = subgroup;
    items.push(item);
  }
  if (source) {
    const projected =
      projection &&
      new Map(
        projection.scenes.map((scene) => [
          storyProjectionStepKey(scene),
          scene,
        ]),
      );
    let section: string | undefined;
    for (const line of source.lines) {
      const { key, operation, annotation, subgroup } = line;
      if (section !== line.sectionId) {
        section = line.sectionId;
        group = undefined;
        if (line.group !== source.title)
          items.push({
            kind: 'section',
            key: 'section:' + key,
            number: line.sectionNumber,
            title: line.group,
          });
      }
      if (!operation) {
        add(
          { kind: 'narrative', key, line, text: line.text, annotation },
          subgroup,
        );
        continue;
      }
      const receipt = source.receipts.get(key);
      const ref = source.executionRefs.get(key);
      const review = receipt && ref ? projected?.get(ref) : undefined;
      add(
        {
          kind: 'operation',
          key,
          line,
          sequence: operation.sequence,
          scene: review ?? receipt,
          reviewable: !!review,
          annotation,
        },
        subgroup,
      );
    }
    return items;
  }
  if (!projection) return items;
  const acts = new Map(
    projection.acts?.flatMap((act) =>
      act.stepIndexes.map((step) => [step, act] as const),
    ),
  );
  const indexes = new Map<ReadingNotes, ReturnType<typeof indexNarratives>>();
  let previousAct: string | undefined;
  for (const scene of projection.scenes) {
    const key = storyProjectionStepKey(scene);
    if (filter && !filter.has(key)) continue;
    const act = acts.get(scene.stepIndex);
    if (act && act.actKey !== previousAct) {
      items.push({
        kind: 'section',
        key: 'act:' + key,
        title: act.storyTitle,
        alias: act.alias,
        instanceLabel: act.instanceLabel,
      });
      group = undefined;
    }
    previousAct = act?.actKey;
    const reading = act?.reading ?? projection.reading;
    let index = reading && indexes.get(reading);
    if (reading && !index) {
      index = indexNarratives(reading);
      indexes.set(reading, index);
    }
    function insert(after?: string) {
      if (filter || !index) return;
      const lines = index.after.get(after);
      if (!lines) return;
      for (const line of lines)
        add(
          {
            kind: 'narrative',
            key: JSON.stringify([act?.actKey, line.id]),
            text: line.text!,
            annotation: line.annotation,
            anchor: scene,
          },
          line.group,
        );
      index.after.delete(after);
    }
    insert();
    const note = index?.notes.get(scene.stepId);
    add(
      {
        kind: 'operation',
        key,
        scene,
        sequence: scene.stepIndex,
        reviewable: true,
        annotation: note?.annotation,
      },
      note?.group,
    );
    insert(scene.stepId);
  }
  return items;
}
