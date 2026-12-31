import {
  uniqueMatch,
  storyExecutionPlan,
  storyScenarioStep,
  type FlowScenarioTrace,
  type FlowStepTrace,
  variationExamples,
  type StoryExecutionPlan,
} from '@evidence/model-core';
import { isFulfillmentRequest } from '@evidence/schema';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { SourceStories } from './useSourceStories';

export type AlternativeState = Pick<
  EditorSessionState,
  | 'persistenceId'
  | 'rootPath'
  | 'persistenceRevision'
  | 'runtimeConnected'
  | 'reloadError'
  | 'persistence'
  | 'graph'
  | 'flows'
  | 'document'
> & {
  session: Pick<
    EditorSessionState['session'],
    'getDocument' | 'isDocumentLocked' | 'requestEdit' | 'revision'
  >;
};
type Model = Pick<EditorSessionState, 'document' | 'flows'>;
export interface ReceiptChoice {
  ref: string;
  label: string;
  position: string;
}

export interface AlternativeScope {
  plan: StoryExecutionPlan;
  choices: ReceiptChoice[];
  labels: Map<string, string>;
  requests: (ReceiptChoice & {
    flow: FlowScenarioTrace;
    step: FlowStepTrace;
    sceneId?: string;
  })[];
  selected: number;
}

export function alternativeScope(
  { document, graph, flows }: Model & Pick<EditorSessionState, 'graph'>,
  { lines, current }: Pick<SourceStories, 'lines' | 'current'>,
  key: string,
): AlternativeScope | undefined {
  const plan = current && storyExecutionPlan(document, current.id);
  if (!plan || plan.diagnostics.length) return;
  const at = lines.findIndex((line) => line.key === key);
  if (at < 0) return;
  const flow =
    plan.route === 'graph' && flows.find((f) => f.flowId === plan.storyId);
  const choices: ReceiptChoice[] = [];
  const labels = new Map<string, string>();
  const requests: AlternativeScope['requests'] = [];
  const nested = flow ? undefined : storyScenarioStep(graph, flows);
  let boundary: string | undefined;
  for (const [index, { operation }] of lines.entries()) {
    if (!operation) continue;
    const ref = operation.row.ref;
    const position = `第 ${operation.sequence} 步`;
    labels.set(ref, flow ? position : `${position} · ${operation.label}`);
    if (index <= at) {
      boundary = ref;
      if (!flow && operation.canOmit)
        choices.push({ ref, label: operation.label, position });
    }
    if (
      index > at ||
      !nested ||
      !operation.canOmit ||
      !isFulfillmentRequest(graph.getEntity(operation.entityId))
    )
      continue;
    const target = nested(plan.storyId, ref);
    if (target?.step.entityKind === 'fulfillment_request') {
      requests.push({
        flow: target.flow,
        step: target.step,
        ref,
        sceneId: operation.sceneId,
        label: target.step.entityLabel,
        position,
      });
    }
  }
  if (flow) {
    const through = flow.steps.find((s) => s.ref === boundary)?.sequence;
    for (const step of flow.steps) {
      const position =
        labels.get(step.ref) ??
        `${step.instanceLabel ?? '关联步骤'} · ${step.sequence}`;
      const choice = { ref: step.ref, label: step.entityLabel, position };
      if (through !== undefined && step.sequence <= through)
        choices.push(choice);
      if (
        step.entityKind === 'fulfillment_request' &&
        through !== undefined &&
        step.sequence <= through
      )
        requests.push({ ...choice, flow, step });
      labels.set(step.ref, `${position} · ${step.entityLabel}`);
    }
  }
  const ancestors = new Set<string>();
  if (boundary) ancestors.add(boundary);
  for (let i = plan.rows.length - 1; i >= 0; i--) {
    const row = plan.rows[i]!;
    if (ancestors.has(row.ref))
      for (const ref of row.dependencies) ancestors.add(ref);
  }
  const selected =
    requests.find(({ ref }) => ref === boundary) ??
    uniqueMatch(requests.filter(({ ref }) => ancestors.has(ref))) ??
    uniqueMatch(requests);
  return {
    plan,
    choices,
    labels,
    requests,
    selected: selected ? requests.indexOf(selected) : -1,
  };
}

export function alternativeCatalog({ document, flows }: Model, flowId: string) {
  const catalog = document.stories;
  const base = catalog.find((story) => story.id === flowId);
  if (!base) throw Error('当前故事已不存在，请重新选择。');
  const related = new Set(
    variationExamples(document, flows, flowId).map(({ id }) => id),
  );
  const others = catalog.filter((story) => story !== base);
  const variants = others.filter(
    ({ id, tags, forkedFrom }) =>
      related.has(id) ||
      tags?.includes(`variation:${flowId}`) ||
      base.tags?.includes(`variation:${id}`) ||
      forkedFrom?.storyId === flowId ||
      base.forkedFrom?.storyId === id,
  );
  return { base, others, variants };
}
