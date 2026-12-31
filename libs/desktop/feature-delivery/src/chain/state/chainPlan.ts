import { toFlowPrefixProgress } from '@evidence/acceptance-compiler';
import type { ChainStartInput } from '@evidence/desktop-contracts/chainDebug';
import type { LiveDeliveryPreview } from '@evidence/desktop-contracts/delivery';
import type {
  FlowPrefixProgress,
  FlowScenarioTrace,
} from '@evidence/model-core';
import type { ResourceProgram } from '@evidence/schema';

export interface ActiveChainTarget {
  sequence: number;
  ref: string;
  entityId: string;
}

type ChainRequest = Omit<ChainStartInput, 'id' | 'target'>;

export function chainPlanOf({
  analysis,
  rootPath,
  revision,
  story,
  stepRef,
  domain,
}: {
  analysis: LiveDeliveryPreview | null;
  rootPath: string;
  revision: number;
  story?: Pick<FlowScenarioTrace, 'flowId' | 'steps' | 'composed'>;
  stepRef?: string;
  domain?: {
    story?: Pick<ResourceProgram, 'id' | 'steps'>;
    stepRef?: string;
  };
}) {
  const storyFlow = analysis?.storyFlows.find(
    ({ storyId }) => storyId === story?.flowId,
  );
  const flowId = domain ? domain.story?.id : storyFlow?.storyId;
  const activeWork =
    story?.steps.find(({ ref }) => ref === stepRef) ??
    story?.steps.find(({ origin }) => story.composed || origin === 'local');
  const lifecycle = domain?.story;
  const domainTargets = lifecycle?.steps.map(
    (step, index): ActiveChainTarget => ({
      ref: lifecycle.id + '#' + step.id,
      entityId: step.entityRef,
      sequence: index + 1,
    }),
  );
  const domainTarget =
    domainTargets?.find(({ ref }) => ref === domain?.stepRef) ??
    domainTargets?.[0];
  const target = domain ? domainTarget : activeWork;
  const targets =
    (domain
      ? domainTargets
      : story?.steps.filter(
          ({ origin }) => story.composed || origin === 'local',
        )) ?? [];
  const readiness = analysis?.storyReadiness.find(
    ({ storyId }) => storyId === flowId,
  );
  const executable =
    !!domain?.story || (readiness?.compiledPrefixLength ?? 0) > 0;
  const request: ChainRequest | undefined =
    analysis?.revision === revision && flowId && executable
      ? { rootPath, revision, flowId }
      : undefined;

  return {
    request,
    flowId,
    activeWork,
    domainTarget,
    target,
    targets,
    targetOfRef: (ref: string | null): ActiveChainTarget | undefined =>
      targets.find((step) => step.ref === ref) ?? target,
  };
}

export function navigatorFlowProgress(
  flows: readonly Pick<FlowScenarioTrace, 'flowId' | 'prefixProgress'>[],
  reports: LiveDeliveryPreview['storyReadiness'] | undefined,
  stale: boolean,
) {
  const progress = new Map<string, FlowPrefixProgress>();
  for (const { flowId, prefixProgress } of flows) {
    if (prefixProgress) progress.set(flowId, prefixProgress);
  }
  if (!stale) {
    for (const report of reports ?? []) {
      progress.set(report.storyId, toFlowPrefixProgress(report));
    }
  }
  return progress;
}
