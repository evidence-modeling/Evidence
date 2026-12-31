import {
  createStoryIndex,
  previewJourneyStep,
  storyExecutionPlan,
  storyScenarioStep,
  storySources,
  strictValidateDomainModel,
} from '@evidence/model-core';
import {
  buildDeterministicWhatIfTriggers,
  evaluateWhatIfTrigger,
  rehearsePlan,
  type StoryRehearsal,
  type WhatIfTrigger,
  type WhatIfTriggerEvaluation,
} from '@evidence/fulfillment';
import { buildDelivery } from '@evidence/api';
import { simulationReadPolicy } from '@evidence/delivery-pipeline';
import { projectAcceptanceTests } from '@evidence/acceptance-compiler';
import {
  readWorkspaceConfig,
  resolveWorkspaceConfig,
} from '@evidence/model-io';
import type { DomainModelDocument, StorySet } from '@evidence/schema';
import { sceneSimulation, simulationOptions } from './sceneSimulation.js';

/** Strict consumers (simulation, MCP) must not use draft delivery results. */
export function storyReadinessFor(
  rootPath: string,
  model: DomainModelDocument,
) {
  if (
    (!model.stories.length &&
      !model.domainStories?.length &&
      !model.readStories.length &&
      !model.businessStories?.length) ||
    !strictValidateDomainModel(model).valid
  )
    return [];
  const config = resolveWorkspaceConfig(readWorkspaceConfig(rootPath));
  const delivery = buildDelivery(model, config.delivery, () => false);
  return projectAcceptanceTests(
    model,
    delivery.routes,
    undefined,
    delivery.openapi,
    {
      delivery,
      execution: { auth: config.delivery.auth, acceptance: config.acceptance },
      authorizeEntitlement: simulationReadPolicy(rootPath),
      readinessOnly: true,
    },
  ).storyReadiness;
}

function recent<Args extends string[], T>(
  capacity: number,
  compute: (...args: Args) => T,
) {
  const entries = new Map<string, T>();
  return (...args: Args) => {
    const key = args.length === 1 ? args[0] : JSON.stringify(args);
    const value = entries.get(key) ?? compute(...args);
    entries.delete(key);
    if (entries.size === capacity) {
      const oldest = entries.keys().next();
      if (!oldest.done) entries.delete(oldest.value);
    }
    entries.set(key, value);
    return value;
  };
}

interface MissingEvidenceTrigger {
  id: 'missing_evidence';
  category: 'missing_evidence';
  label: string;
  stepRef: string;
  triggerSummary: string;
  hypothesis: { omit: { stepRef: string; entityRef: string }[] };
  expectedItems: [];
}

export interface StorySimulation {
  triggers: readonly (WhatIfTrigger | MissingEvidenceTrigger)[];
  evaluation?:
    | (WhatIfTriggerEvaluation & { observation: 'simulation' })
    | (StoryRehearsal & { trigger: MissingEvidenceTrigger; ruleOutcomes: [] });
}

function omission(
  stepRef: string,
  entityRef: string,
  label: string,
): MissingEvidenceTrigger {
  return {
    id: 'missing_evidence',
    category: 'missing_evidence',
    label: '缺少这份凭证',
    stepRef,
    triggerSummary: `不提供《${label}》`,
    hypothesis: { omit: [{ stepRef, entityRef }] },
    expectedItems: [],
  };
}

/** One immutable editor revision. CLI and RPC select the same executable row. */
export class StoryReader {
  readonly index;
  readonly read;
  readonly step;
  readonly scenario;
  private readonly plan;
  private readonly sources;

  constructor(
    document: DomainModelDocument,
    private readonly root?: string,
  ) {
    const index = createStoryIndex(document);
    this.index = index;
    this.read = recent(12, (flowId: string) => index.read(flowId));
    let set: StorySet | undefined;
    const sources = () => (set ??= storySources(document));
    this.sources = sources;
    const planFor = recent(12, (flowId: string) =>
      storyExecutionPlan(document, flowId, sources()),
    );
    this.plan = planFor;
    const project = storyScenarioStep(index.graph, index.flows);
    const resolve = recent(48, (flowId: string, stepRef: string) => {
      const plan = planFor(flowId);
      if (!plan) {
        const { flow, step } = index.step(flowId, stepRef);
        if (flow.source !== 'structural') throw Error('STEP_NOT_FOUND');
        return { flow, step, title: flow.flowTitle, issued: false };
      }
      if (!plan.authored || plan.diagnostics.length)
        throw Error('STEP_NOT_FOUND');
      // An expanded journey may still be displayed by its graph refs, even
      // though bindings require the scene engine. Never guess a template alias.
      const projected =
        plan.route === 'scenes' &&
        index.flows.some(
          (flow) =>
            flow.flowId === flowId && flow.steps.some((s) => s.ref === stepRef),
        )
          ? index.step(flowId, stepRef)
          : undefined;
      const rows = plan.rows.filter(
        (row) =>
          row.ref === stepRef || (projected && row.issue?.ref === stepRef),
      );
      if (rows.length !== 1) throw Error('STEP_NOT_FOUND');
      const row = rows[0]!;
      if ('operation' in row.step && row.step.operation !== 'issue') return;
      const options = simulationOptions(root, document, plan);
      if (plan.route === 'graph') {
        const { flow, step } = index.step(flowId, row.ref);
        const baseline = rehearsePlan(
          document,
          { ...options, through: row.ref },
          sources(),
          plan,
        );
        return {
          flow: { ...flow, plan },
          step,
          title: plan.title,
          issued: baseline.passed,
        };
      }
      const { observed, issued, scene } = sceneSimulation(
        document,
        sources(),
        plan,
        options,
        row.ref,
      );
      const target = project(flowId, row.ref, plan, observed);
      if (!target) throw Error('STEP_NOT_FOUND');
      return {
        ...target,
        flow: { ...target.flow, plan, scene },
        issued,
        projected,
      };
    });
    this.scenario = (flowId: string, stepRef: string) => {
      const target = resolve(flowId, stepRef);
      if (!target) throw Error('STEP_NOT_FOUND');
      return target;
    };
    this.step = recent(48, (flowId: string, stepRef: string) => {
      const target = resolve(flowId, stepRef);
      if (!target) return { triggers: [] };
      const { flow, step, issued } = target;
      const trials = buildDeterministicWhatIfTriggers(index.graph, flow, step);
      const preview =
        'projected' in target && target.projected ? target.projected : target;
      return {
        preview: previewJourneyStep(
          document,
          preview.flow,
          preview.step,
          index.graph,
        ),
        triggers: issued
          ? [...trials, omission(step.ref, step.entityId, step.entityLabel)]
          : trials,
      };
    });
  }

  simulation(
    flowId: string,
    stepRef: string,
    triggerId?: string,
    scope: 'authored' | 'editor' = 'editor',
  ): StorySimulation {
    const plan = this.plan(flowId);
    if (
      plan
        ? !plan.authored
        : scope === 'authored' ||
          !this.index.flows.some(
            (f) => f.flowId === flowId && f.source === 'structural',
          )
    )
      throw Error('FLOW_NOT_FOUND');
    if (triggerId === undefined)
      return { triggers: this.step(flowId, stepRef).triggers };
    return this.simulate(flowId, stepRef, triggerId);
  }

  simulate(
    flowId: string,
    stepRef: string,
    triggerId: string,
  ): Required<StorySimulation> {
    const { triggers } = this.step(flowId, stepRef);
    const matches = triggers.filter(({ id }) => id === triggerId);
    if (matches.length !== 1) throw Error('TRIGGER_NOT_FOUND');
    const trigger = matches[0]!;
    if (trigger.category === 'missing_evidence') {
      const plan = this.plan(flowId)!;
      const { document } = this.index.graph;
      const replay = rehearsePlan(
        document,
        {
          ...simulationOptions(this.root, document, plan),
          omit: [trigger.stepRef],
        },
        this.sources(),
        plan,
      );
      return { triggers, evaluation: { trigger, ...replay, ruleOutcomes: [] } };
    }
    const { flow, step } = this.scenario(flowId, stepRef);
    const evaluation = evaluateWhatIfTrigger(
      this.index.graph,
      flow,
      step,
      trigger,
      { collectRuleErrors: true },
    );
    return {
      triggers,
      evaluation: { ...evaluation, observation: 'simulation' as const },
    };
  }
}
