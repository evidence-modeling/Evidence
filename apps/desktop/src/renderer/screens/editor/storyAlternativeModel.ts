import {
  authoredStories,
  storyExecutionPlan,
  storyExecutionRef,
  storyScenarioStep,
  type FlowScenarioTrace,
  type FlowStepTrace,
  variationExamples,
  type StoryExecutionPlan,
} from '@evidence/model-core';
import { isFulfillmentRequest, type Story } from '@evidence/schema';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { SourceLine, SourceStories } from './useSourceStories';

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
  { lines, current, set }: Pick<SourceStories, 'lines' | 'current' | 'set'>,
  key: string,
): AlternativeScope | undefined {
  const plan = current && storyExecutionPlan(document, current.id, set);
  if (!plan?.authored) return;
  const at = lines.findIndex((line) => line.key === key);
  if (at < 0) return;
  const flow =
    plan.route === 'graph' && flows.find((f) => f.flowId === plan.storyId);
  const choices: ReceiptChoice[] = [];
  const labels = new Map<string, string>();
  const requests: AlternativeScope['requests'] = [];
  const nested = flow ? undefined : storyScenarioStep(graph, flows, set);
  let boundary: string | undefined;
  for (const [index, { operation }] of lines.entries()) {
    if (!operation) continue;
    const ref = storyExecutionRef(plan, operation.ref);
    const position = `第 ${operation.sequence} 步`;
    labels.set(ref, flow ? position : `${position} · ${operation.label}`);
    if (index <= at) {
      boundary = ref;
      if (!flow && operation.canOmit)
        choices.push({ ref, label: operation.label, position });
    }
    if (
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
      if (step.entityKind === 'fulfillment_request')
        requests.push({ ...choice, flow, step });
      labels.set(step.ref, `${position} · ${step.entityLabel}`);
    }
  }
  let selected = requests.findIndex((request) => request.ref === boundary);
  if (selected < 0 && boundary && requests.length > 1) {
    const sceneId = !flow ? lines[at]?.operation?.sceneId : undefined;
    const candidate = requests.find((request) => request.sceneId === sceneId);
    if (candidate) {
      const target = sceneId
        ? candidate.flow.flowId + boundary.slice(boundary.indexOf('#'))
        : boundary;
      const ancestors = new Set([target]);
      for (let i = candidate.flow.steps.length - 1; i >= 0; i--) {
        const step = candidate.flow.steps[i]!;
        if (ancestors.has(step.ref))
          for (const ref of step.basedOn) ancestors.add(ref);
      }
      selected = requests.findLastIndex(
        (request) =>
          request.sceneId === sceneId && ancestors.has(request.step.ref),
      );
      if (selected < 0) selected = requests.indexOf(candidate);
    }
  }
  return { plan, choices, labels, requests, selected: Math.max(0, selected) };
}

export function alternativeCatalog({ document, flows }: Model, flowId: string) {
  const catalog = authoredStories(document);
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

/** A new simulated scenario is separate from the selected occurrence and its
 * source, even if the original is a real-world record. No inferred rule. */
export function branchStory(
  base: Story,
  line: SourceLine,
  condition: string,
  disposition: string,
  next?: Story,
): Story {
  const title = condition.trim();
  return {
    type: 'story',
    id: `variant-${crypto.randomUUID()}`,
    title,
    inputs: {},
    provenance: 'simulation',
    tags: [`variation:${base.id}`],
    description: `「${base.title}」${line.group} · ${line.key}`,
    scenes: [
      {
        id: 'alternative',
        title,
        steps: [
          {
            kind: 'narrative',
            id: 'condition',
            text: `在「${line.text}」这一步，如果${title}`,
          },
          { kind: 'narrative', id: 'disposition', text: disposition.trim() },
          ...(next
            ? [
                {
                  kind: 'reference' as const,
                  id: 'continuation',
                  storyRef: next.id,
                  bindings: {},
                },
              ]
            : []),
        ],
      },
    ],
  };
}
