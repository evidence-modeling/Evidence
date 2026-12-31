import type {
  StoryReadinessGap,
  StoryReadinessReport,
  StoryStepReadiness,
} from '@evidence/acceptance-compiler';
import type { StoryChangeReviewResult } from '@evidence/desktop-contracts/story';
import {
  createDomainGraph,
  projectRehearsalFacts,
  resolveJourney,
  resolveStory,
  storyExecutionIndex,
  type DomainGraph,
} from '@evidence/model-core';
import {
  canonicalStepRef,
  equalJsonData,
  type DomainModelDocument,
} from '@evidence/schema';
import {
  reviewStorySources,
  type ChangeImpact,
  type ReviewStory,
} from './ChangeReviewModel';

type Readiness = NonNullable<StoryChangeReviewResult['readiness']>;
type Fields = Readonly<Record<string, unknown>>;

export interface RehearsalFieldChange {
  field: string;
  label: string;
  before: unknown;
  after: unknown;
}

export interface RehearsalStepChange {
  ref: string;
  label: string;
  fields: RehearsalFieldChange[];
}

export interface RehearsalFailure {
  key: string;
  status: 'new' | 'persistent' | 'cleared' | 'baseline-only' | 'current-only';
  gap: StoryReadinessGap;
  previous?: StoryReadinessGap;
}

export interface RehearsalFlowChange {
  id: string;
  kind?: ReviewStory['type'];
  title: string;
  fields: readonly RehearsalStepChange[];
  failures: readonly RehearsalFailure[];
  before?: StoryReadinessReport;
  after?: StoryReadinessReport;
  fieldError?: string;
}

interface ReplayReceipt {
  label: string;
  entityRef: string;
  fields: Fields;
}

function receiptIndex(
  graph: DomainGraph,
  flow: ReviewStory | undefined,
  sources: ReadonlyMap<string, ReviewStory>,
) {
  const receipts = new Map<string, ReplayReceipt>();
  if (!flow) return receipts;
  const flowId = flow.id;
  let position = 0;
  let expandIssues = false;
  function recordSource(
    system: Exclude<ReviewStory, { type: 'business_story' }>,
    scene?: { id: string; title: string },
  ) {
    const prefix = scene ? `${flowId}/${scene.id}` : system.id;
    for (const step of system.steps) {
      position++;
      if (step.operation === 'issue' && !scene) {
        expandIssues = true;
        continue;
      }
      const query = step.operation === 'read' || step.operation === 'list';
      const operation = query
        ? step.operation === 'list'
          ? '读操作（列表）'
          : '读操作（详情）'
        : step.operation === 'issue'
          ? '出具凭证'
          : '领域样本';
      receipts.set(canonicalStepRef(prefix, step.id), {
        label: `${scene ? `${scene.title} · ` : ''}第 ${position} 步 · ${operation} · ${step.activity}`,
        entityRef: 'entityRef' in step ? step.entityRef : step.evidenceRef,
        fields: {
          ...('values' in step && step.values),
          ...step.expect,
          '@asOf': step.asOf,
          ...(query && {
            '@query': step.queryParams,
            '@scope': step.scope,
            '@actor': step.actorRef,
            '@denied': step.deniedActorRefs,
            '@source':
              step.operation === 'read' ? step.targetRef : step.parentRef,
            '@link': step.halRel,
            '@kind': step.readKind,
            '@entitlement':
              step.operation === 'read' ? step.entitlementRef : undefined,
          }),
        },
      });
    }
  }
  if (flow.type === 'business_story') {
    // Scene replay and graph expansion have different occurrence identities.
    const { businessStories, readStories } = storyExecutionIndex(
      graph.document,
    );
    if (
      !flow.assembly ||
      businessStories.some(({ id }) => id === flow.id) ||
      readStories.some(
        (read) => read.fulfillmentStoryRef === flow.assembly?.rootStoryRef,
      )
    ) {
      for (const scene of flow.scenes) {
        if (scene.kind === 'narrative') continue;
        const source = sources.get(scene.storyRef);
        if (source && source.type !== 'business_story')
          recordSource(source, scene);
      }
      return receipts;
    }
  } else {
    recordSource(flow);
    if (!expandIssues) return receipts;
  }
  const expanded =
    flow.type === 'business_story'
      ? resolveJourney(graph.document, flow.id)
      : resolveStory(graph.document, flow.id);
  const facts = projectRehearsalFacts(graph, expanded);
  for (const fixture of expanded.fixtures)
    receipts.set(fixture.ref, {
      label: '前置样本',
      entityRef: fixture.workObjectRef,
      fields: fixture.values,
    });
  for (const step of expanded.steps) {
    const ordinal =
      step.origin === 'local' && flow.type === 'fulfillment_story'
        ? (step.sourcePosition ?? step.sequence)
        : step.sequence;
    receipts.set(step.ref, {
      label: `第 ${ordinal} 步 · ${step.activity}`,
      entityRef: step.workObjectRef,
      fields: {
        ...facts.get(step.ref)!.values,
        ...step.expect,
        '@asOf': step.asOf,
      },
    });
  }
  return receipts;
}

const fieldLabels: Record<string, string> = {
  '@asOf': '演练时点',
  '@query': '查询参数',
  '@scope': '查询范围',
  '@actor': '查询角色',
  '@denied': '禁止访问的角色',
  '@source': '查询来源',
  '@link': '关联关系',
  '@kind': '查询方式',
  '@entitlement': '授权来源',
};

function receiptChanges(
  before: Map<string, ReplayReceipt>,
  after: Map<string, ReplayReceipt>,
  graphs: { before: DomainGraph; after: DomainGraph },
) {
  const result: RehearsalStepChange[] = [];
  for (const ref of new Set([...before.keys(), ...after.keys()])) {
    const left = before.get(ref);
    const right = after.get(ref);
    const receipt = (right ?? left)!;
    const graph = right ? graphs.after : graphs.before;
    const entityLabel =
      graph.getEntity(receipt.entityRef)?.label ?? receipt.entityRef;
    const labels = new Map(
      graph
        .attributesOf(receipt.entityRef)
        .map(({ name, label }) => [name, label]),
    );
    const fields: RehearsalFieldChange[] = [];
    for (const field of new Set([
      ...Object.keys(left?.fields ?? {}),
      ...Object.keys(right?.fields ?? {}),
    ])) {
      const a = left?.fields[field];
      const b = right?.fields[field];
      if (equalJsonData(a, b)) continue;
      fields.push({
        field,
        label: fieldLabels[field] ?? labels.get(field) ?? field,
        before: a,
        after: b,
      });
    }
    if (fields.length)
      result.push({ ref, label: `${receipt.label} · ${entityLabel}`, fields });
  }
  return result;
}

function stateChanges(report: StoryReadinessReport | undefined) {
  const receipts = new Map<string, ReplayReceipt>();
  for (const step of report?.steps ?? []) {
    for (const change of step.stateChanges ?? []) {
      const ref = JSON.stringify([
        step.stepKey,
        change.entityRef,
        change.instanceId,
        change.field,
      ]);
      receipts.set(ref, {
        label: `第 ${step.stepSequence} 步 · 状态变化`,
        entityRef: change.entityRef,
        fields: {
          [change.field]: { 变更前: change.before, 变更后: change.after },
        },
      });
    }
  }
  return receipts;
}

function indexedFailures(report: StoryReadinessReport | undefined) {
  const steps = new Map<string, StoryStepReadiness>();
  const gaps = new Map<string, { stepKey: string; gap: StoryReadinessGap }>();
  for (const step of report?.steps ?? []) {
    const stepKey = step.stepKey ?? step.stepId;
    steps.set(stepKey, step);
    for (const gap of step.ownGaps) {
      if (gap.kind !== 'rule_failure' && gap.kind !== 'unresolvable_derivation')
        continue;
      const key = JSON.stringify([
        stepKey,
        gap.kind,
        gap.ruleFailure?.ruleId,
        gap.fieldName,
      ]);
      gaps.set(key, { stepKey, gap });
    }
  }
  return { steps, gaps };
}

function failureChanges(
  before: StoryReadinessReport | undefined,
  after: StoryReadinessReport | undefined,
  readiness: Readiness | undefined,
  hasBaselineFlow: boolean,
) {
  const left = indexedFailures(before);
  const right = indexedFailures(after);
  const result: RehearsalFailure[] = [];
  for (const [key, { stepKey, gap }] of right.gaps) {
    const previous = left.gaps.get(key);
    const beforeStep = left.steps.get(stepKey);
    const comparable =
      readiness?.before.kind === 'ready' &&
      (!hasBaselineFlow ||
        (before && !beforeStep) ||
        beforeStep?.status === 'compiled');
    result.push({
      key,
      status: previous ? 'persistent' : comparable ? 'new' : 'current-only',
      gap,
      previous: previous?.gap,
    });
  }
  for (const [key, { stepKey, gap }] of left.gaps) {
    if (right.gaps.has(key)) continue;
    result.push({
      key,
      status:
        right.steps.get(stepKey)?.status === 'compiled'
          ? 'cleared'
          : 'baseline-only',
      gap,
    });
  }
  return result;
}

export function reviewRehearsals(
  baseline: DomainModelDocument,
  current: DomainModelDocument,
  impact: readonly ChangeImpact[],
  review: StoryChangeReviewResult | undefined,
  sources = reviewStorySources(baseline, current),
): RehearsalFlowChange[] {
  const readiness = review?.readiness;
  const compiled = new Map<
    string,
    NonNullable<StoryChangeReviewResult['receipts']>[number][]
  >();
  for (const receipt of review?.receipts ?? []) {
    const group = compiled.get(receipt.flowId);
    if (group) group.push(receipt);
    else compiled.set(receipt.flowId, [receipt]);
  }
  const { before: beforeFlows, after: afterFlows } = sources;
  const beforeReports = new Map(
    readiness?.before.kind === 'ready'
      ? readiness.before.flows.map((flow) => [flow.storyId, flow])
      : [],
  );
  const afterReports = new Map(
    readiness?.after.kind === 'ready'
      ? readiness.after.flows.map((flow) => [flow.storyId, flow])
      : [],
  );
  const impactedFlows = impact.filter(
    ({ kind }) => kind !== 'object' && kind !== 'rule',
  );
  const ids = new Set([
    ...impactedFlows.map(({ id }) => id),
    ...beforeReports.keys(),
    ...afterReports.keys(),
    ...compiled.keys(),
  ]);
  const impactedIds = new Set(impactedFlows.map(({ id }) => id));
  const result: RehearsalFlowChange[] = [];
  const beforeGenerated = storyExecutionIndex(baseline).generated;
  const afterGenerated = storyExecutionIndex(current).generated;
  let graphs: { before: DomainGraph; after: DomainGraph } | undefined;
  for (const id of ids) {
    const left = beforeFlows.get(id);
    const right = afterFlows.get(id);
    if ((right ? afterGenerated : beforeGenerated).includes(id)) continue;
    const before = beforeReports.get(id);
    const after = afterReports.get(id);
    const failures = failureChanges(
      before,
      after,
      readiness,
      left !== undefined,
    );
    const compilationChanged =
      before?.compiledPrefixLength !== after?.compiledPrefixLength ||
      before?.frontierCategory !== after?.frontierCategory ||
      before?.fullyReady !== after?.fullyReady;
    const compiledReceipts = compiled.get(id);
    if (
      !impactedIds.has(id) &&
      !failures.length &&
      !compilationChanged &&
      !compiledReceipts
    )
      continue;
    const report: RehearsalFlowChange = {
      id,
      kind: right?.type ?? left?.type,
      title: right?.title ?? left?.title ?? id,
      fields: [],
      failures,
      before,
      after,
    };
    try {
      graphs ??= {
        before: createDomainGraph(baseline),
        after: createDomainGraph(current),
      };
      const a = receiptIndex(graphs.before, left, beforeFlows);
      const b = receiptIndex(graphs.after, right, afterFlows);
      const computed = new Map(
        compiledReceipts?.map((receipt) => [receipt.stepRef, receipt]),
      );
      const authored = receiptChanges(a, b, graphs).flatMap((step) => {
        const receipt = computed.get(step.ref);
        if (!receipt) return [step];
        const names = new Set(receipt.fields.map(({ name }) => name));
        const fields = step.fields.filter(({ field }) => !names.has(field));
        return fields.length ? [{ ...step, fields }] : [];
      });
      report.fields = [
        ...authored,
        ...[...computed.values()].map(({ stepRef, entityRef, fields }) => {
          const entity = graphs!.after.getEntity(entityRef);
          const labels = new Map(
            entity?.attributes?.map(({ name, label }) => [name, label]),
          );
          return {
            ref: `replay:${stepRef}`,
            label: `${b.get(stepRef)?.label ?? stepRef} · ${entity?.label ?? entityRef} · 离线演练结果`,
            fields: fields.map(({ name, before, after }) => ({
              field: name,
              label: labels.get(name) ?? name,
              before,
              after,
            })),
          };
        }),
        ...(before && after
          ? receiptChanges(stateChanges(before), stateChanges(after), graphs)
          : []),
      ];
    } catch (error) {
      report.fieldError =
        error instanceof Error ? error.message : String(error);
    }
    result.push(report);
  }
  return result;
}
