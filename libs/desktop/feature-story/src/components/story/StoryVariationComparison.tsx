import {
  variationExamples,
  variationRouteBindings,
  type FlowScenarioTrace,
} from '@evidence/model-core';
import { useMemo, useState } from 'react';
import type { CanvasAiIntent } from '@evidence/desktop-contracts/canvas';
import type { LiveDeliveryPreview } from '@evidence/desktop-contracts/delivery';
import {
  projectBusinessVariationComparison,
  type VariationComparisonRestoreState,
  type VariationComparisonVisitTarget,
} from '../../model/variationComparison';
import {
  useStoryComparisonState,
  type StoryComparisonSource,
} from '../../state/useStoryComparison';
import {
  VariationComparisonView,
  type ComparisonAction,
} from './VariationComparisonView';

export type { VariationComparisonRestoreState, VariationComparisonVisitTarget };

export function StoryVariationComparison({
  source,
  flows,
  baseStoryId,
  variantStoryId,
  originStepRef,
  engineering,
  analysis,
  busy,
  restoreState,
  onBack,
  onSelect,
  onVisit,
  onViewConcept,
  renderChecks,
  onDraft,
}: {
  source: StoryComparisonSource;
  flows: readonly FlowScenarioTrace[];
  baseStoryId: string;
  variantStoryId?: string;
  originStepRef?: string;
  engineering: boolean;
  analysis?: Pick<
    LiveDeliveryPreview,
    'revision' | 'storyFlows' | 'candidateRoutes'
  > | null;
  busy: boolean;
  restoreState?: VariationComparisonRestoreState;
  onBack: () => void;
  onSelect: (base: string, variant: string) => void;
  onVisit: (target: VariationComparisonVisitTarget) => boolean;
  onViewConcept?: React.ComponentProps<
    typeof VariationComparisonView
  >['onViewConcept'];
  renderChecks?: (
    base: FlowScenarioTrace,
    variant?: FlowScenarioTrace,
  ) => React.ReactNode;
  onDraft: (
    intent: CanvasAiIntent,
    selection: {
      revision: number;
      stepRef?: string;
      mentionedStoryId?: string;
    } & (
      | {
          kind: 'variation';
          comparisonFlowId?: string;
          comparisonStepRef?: string;
        }
      | (Extract<ComparisonAction, { kind: 'comparison' }> & {
          comparisonFlowId: string;
          comparisonStepRef?: string;
        })
    ),
  ) => void;
}) {
  const { related, examples } = useMemo(() => {
    const related = variationExamples(source.document, flows, baseStoryId);
    const seen = new Set([baseStoryId, ...related.map(({ id }) => id)]);
    const others = flows.filter(
      ({ flowId, source }) => source === 'authored' && !seen.has(flowId),
    );
    return {
      related,
      examples: [
        ...related,
        ...others.map(({ flowId: id, flowTitle: title }) => ({ id, title })),
      ],
    };
  }, [source.document, flows, baseStoryId]);
  const restored =
    restoreState?.baseStoryId === baseStoryId ? restoreState : undefined;
  const viewKey = JSON.stringify([source.handle, source.rootPath, baseStoryId]);
  const [defaultCandidate, setDefaultCandidate] = useState({
    viewKey,
    id: related[0]?.id,
  });
  if (
    defaultCandidate.viewKey !== viewKey ||
    (defaultCandidate.id === undefined && related[0])
  )
    setDefaultCandidate({ viewKey, id: related[0]?.id });
  const selectedId =
    variantStoryId ?? restored?.variantStoryId ?? defaultCandidate.id;
  const selectedExample = examples.find(({ id }) => id === selectedId);
  const variantId = selectedExample?.id;
  const baseFlow = flows.find(({ flowId }) => flowId === baseStoryId);
  const variantFlow = flows.find(({ flowId }) => flowId === variantId);
  const invalidCandidate = selectedId !== undefined && !variantId;
  const comparison = useStoryComparisonState({
    ...source,
    flowId: baseFlow?.flowId,
    variantId: variantFlow?.flowId,
  });
  const base =
    comparison.data?.before?.flowId === baseStoryId
      ? comparison.data.before
      : undefined;
  const variant =
    variantId && comparison.data?.after?.flowId === variantId
      ? comparison.data.after
      : undefined;
  const currentAnalysis =
    analysis?.revision === source.revision ? analysis : undefined;
  const rows = useMemo(() => {
    if (!base || !variant || !baseFlow || !variantFlow) return [];
    const bindings = variationRouteBindings(
      [baseFlow.flowId, variantFlow.flowId],
      currentAnalysis?.storyFlows ?? [],
      currentAnalysis?.candidateRoutes ?? [],
    );
    return projectBusinessVariationComparison({
      base,
      variant,
      baseFlow,
      variantFlow,
      document: source.document,
      bindings,
    });
  }, [base, variant, baseFlow, variantFlow, source.document, currentAnalysis]);
  const baseTitle = base?.storyTitle ?? baseFlow?.flowTitle ?? baseStoryId;
  const variantTitle = variant?.storyTitle ?? selectedExample?.title;
  const evolutionUnavailable = baseFlow?.kind === 'breach_branch';
  const error =
    comparison.error ??
    (comparison.data && (!base || !variant)
      ? '无法取得所选故事的投影。'
      : undefined);

  return (
    <VariationComparisonView
      key={viewKey}
      revision={source.revision}
      baseStoryId={baseStoryId}
      baseTitle={baseTitle}
      variantTitle={variantTitle}
      examples={examples}
      variantId={variantId}
      invalidCandidate={invalidCandidate}
      rows={rows}
      resultAvailable={!!base && !!variant}
      loading={comparison.loading}
      error={error}
      onRetry={source.handle === undefined ? undefined : comparison.retry}
      busy={busy}
      checks={baseFlow && renderChecks?.(baseFlow, variantFlow)}
      evolutionUnavailable={evolutionUnavailable}
      engineering={engineering}
      restoreState={
        restored?.variantStoryId === selectedId ? restored : undefined
      }
      originStepRef={originStepRef}
      onBack={onBack}
      onSelect={(id) => onSelect(baseStoryId, id)}
      onVisit={onVisit}
      onViewConcept={onViewConcept}
      onDraft={(task, action, scope) => {
        if (busy || evolutionUnavailable || baseFlow?.source !== 'authored')
          return;
        if (
          action.kind === 'comparison' &&
          (!variantId || !base || !variant || comparison.loading || error)
        )
          return;
        const changePoint = typeof scope === 'string' ? undefined : scope;
        const baseStep = changePoint?.base;
        const variantStep = changePoint?.variant;
        const stepRef =
          typeof scope === 'string' ? scope : baseStep?.target?.stepRef;
        const comparisonStepRef = variantStep?.target?.stepRef;
        const baseStepLabel =
          stepRef &&
          (baseStep
            ? `${baseStep.scene.documentCard.title}（${stepRef}）`
            : stepRef);
        const readOnly = action.kind === 'comparison' && !action.variationKind;
        onDraft(
          {
            focus: { kind: 'canvas' },
            ...(readOnly && { readOnly: true }),
            prompt: [
              task,
              `主例：${baseTitle}（${baseStoryId}）。`,
              baseStepLabel && `主例步骤：${baseStepLabel}。`,
              (action.kind === 'comparison' || comparisonStepRef) &&
                `对照例：${variantTitle}（${variantId}）。`,
              variantStep &&
                comparisonStepRef &&
                `对照例步骤：${variantStep.scene.documentCard.title}（${comparisonStepRef}）。`,
              action.kind === 'comparison'
                ? '请以两例实际记录的业务输入、履约步骤和凭证为依据。'
                : '请区分已有的履约事实和需要补写的示例数据。',
            ]
              .filter(Boolean)
              .join('\n'),
            sketch: false,
          },
          {
            revision: source.revision,
            stepRef,
            ...(action.kind === 'variation' &&
              stepRef &&
              comparisonStepRef &&
              variantId && { mentionedStoryId: variantId }),
            ...(action.kind === 'comparison'
              ? {
                  ...action,
                  comparisonFlowId: variantId!,
                  ...(comparisonStepRef && { comparisonStepRef }),
                }
              : {
                  ...action,
                  ...(!stepRef &&
                    variantId &&
                    comparisonStepRef && {
                      comparisonFlowId: variantId,
                      comparisonStepRef,
                    }),
                }),
          },
        );
      }}
    />
  );
}
