import {
  createStoryIndex,
  previewJourneyStep,
  storyScenarioStep,
  strictValidateDomainModel,
} from '@evidence/model-core';
import {
  buildDeterministicWhatIfTriggers,
  evaluateWhatIfTrigger,
} from '@evidence/fulfillment';
import { buildDelivery } from '@evidence/api';
import { simulationReadPolicy } from '@evidence/delivery-pipeline';
import { projectAcceptanceTests } from '@evidence/acceptance-compiler';
import {
  readWorkspaceConfig,
  resolveWorkspaceConfig,
} from '@evidence/model-io';
import type { DomainModelDocument } from '@evidence/schema';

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

/** One immutable editor revision. All computations here finish synchronously. */
export class StoryReader {
  readonly index;
  readonly read;
  readonly step;
  readonly scenario;

  constructor(document: DomainModelDocument) {
    const index = createStoryIndex(document);
    this.index = index;
    this.read = recent(12, (flowId: string) => index.read(flowId));
    const nested = storyScenarioStep(index.graph, index.flows);
    const roots = new Set(index.flows.map(({ flowId }) => flowId));
    this.scenario = recent(48, (flowId: string, stepRef: string) => {
      if (!roots.has(flowId)) {
        const target = nested(flowId, stepRef);
        if (target) return target;
      }
      const { flow, step } = index.step(flowId, stepRef);
      return { flow, step, title: flow.flowTitle };
    });
    this.step = recent(48, (flowId: string, stepRef: string) => {
      const { flow, step } = this.scenario(flowId, stepRef);
      return {
        preview: previewJourneyStep(document, flow, step, index.graph),
        triggers: buildDeterministicWhatIfTriggers(index.graph, flow, step),
      };
    });
  }

  simulate(flowId: string, stepRef: string, triggerId: string) {
    const { flow, step } = this.scenario(flowId, stepRef);
    const { triggers } = this.step(flowId, stepRef);
    const trigger = triggers.find(({ id }) => id === triggerId);
    if (!trigger) throw Error('TRIGGER_NOT_FOUND');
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
