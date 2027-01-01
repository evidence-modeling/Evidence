import { deliveryCaseSource as caseSource } from '@evidence/acceptance-compiler';
import type { LiveDeliveryPreview } from '@evidence/desktop-contracts/delivery';
import type { DomainModelDocument } from '@evidence/schema';
import { Button, TabsContent } from '@evidence/desktop-ui-kit';
import type { DeliveryConceptLookup } from '../../model/conceptNavigation';
import { deliverySources } from '../../model/deliveryStories';
import type { DeliveryOpenTarget } from '../../model/contractBrowser';
import type { DeliverySheetProps } from './DeliverySheet';
import { AcceptanceFrontierBanner } from './AcceptanceFrontierBanner';
import { DeliveryAcceptancePreview } from './DeliveryAcceptancePreview';
import { FlowReviewWorkspace } from './FlowReviewWorkspace';
import type { DeliveryAcceptanceNavigation } from './deliverySheetAcceptanceSelection';

export function DeliverySheetAcceptancePanel({
  active,
  visible,
  analysis,
  model,
  current,
  allowLocation,
  allowDebug,
  navigation,
  onReturnToContracts,
  onReviewOperation,
  onJumpToFrontier,
  renderScenarioAction,
  onDebugStep,
  acceptanceReceipts,
  onFocusEntity,
  onViewConcept,
}: Pick<
  DeliverySheetProps,
  | 'onJumpToFrontier'
  | 'renderScenarioAction'
  | 'onDebugStep'
  | 'acceptanceReceipts'
  | 'onFocusEntity'
> & {
  active: boolean;
  visible: boolean;
  analysis: LiveDeliveryPreview | null;
  model?: DomainModelDocument;
  current: boolean;
  allowLocation: boolean;
  allowDebug: boolean;
  navigation: DeliveryAcceptanceNavigation;
  onReturnToContracts: () => void;
  onReviewOperation: (target: DeliveryOpenTarget) => void;
  onViewConcept?: (
    focusKey: string,
    ...args: Parameters<DeliveryConceptLookup>
  ) => void;
}) {
  const {
    state,
    selectStory,
    selectNegative,
    selectRoute,
    clearStory,
    setCompiledExpanded,
    setCases,
    setFilter,
    setMode,
    setShowReads,
  } = navigation;
  const {
    storyId: activeStoryId,
    selection,
    negativeId,
    filter,
    mode,
    showReads,
    compiledExpanded,
    cases,
  } = state;
  const source = activeStoryId
    ? deliverySources(model)?.byId.get(activeStoryId)
    : undefined;
  const standalone =
    source && !analysis?.storyFlows.some(({ storyId }) => storyId === source.id)
      ? source
      : undefined;
  return (
    <TabsContent value="bruno" hidden={!active}>
      {analysis && (
        <>
          <AcceptanceFrontierBanner
            analysis={analysis}
            current={allowLocation}
            onJumpToFrontier={onJumpToFrontier}
          />
          {standalone && (
            <Button
              variant="outline"
              size="xs"
              className="mx-2 mt-2 self-start"
              onClick={onReturnToContracts}
            >
              返回故事与接口
            </Button>
          )}
          <DeliveryAcceptancePreview
            visible={visible}
            scenarioAction={
              allowDebug ? renderScenarioAction?.(activeStoryId) : undefined
            }
            analysis={analysis}
            storyId={activeStoryId}
            standaloneTitle={standalone?.title}
            document={model}
            expanded={compiledExpanded ?? true}
            onExpanded={setCompiledExpanded}
            onSelectStory={selectStory}
            onReviewOperation={allowLocation ? onReviewOperation : undefined}
            caseState={cases}
            onCaseStateChange={setCases}
            acceptanceReceipts={acceptanceReceipts}
            stale={!current}
            onDebugStep={
              allowDebug && onDebugStep
                ? (id, intent) => onDebugStep(id, intent, 'bruno')
                : undefined
            }
          />
          {!standalone &&
            (analysis.storyFlows.length > 0 ||
              analysis.reviewRoutes.length > 0 ||
              analysis.preview.limitations.length > 0) && (
              <details
                data-concept-details="flow-review"
                className="mx-5 border-t border-border py-3"
              >
                <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
                  流程与接口详情
                </summary>
                <FlowReviewWorkspace
                  analysis={analysis}
                  activeStoryId={activeStoryId}
                  onSelectStory={selectStory}
                  selectedRouteId={selection.routeId}
                  selectedStepRef={selection.stepRef}
                  selectedNegativeId={negativeId}
                  onSelectNegative={(id) => {
                    const item =
                      selection.routeId &&
                      analysis.preview.negativeDefenses[
                        selection.routeId
                      ]?.find(({ id: itemId }) => itemId === id);
                    selectNegative(id, item ? caseSource(item) : undefined);
                  }}
                  filter={filter}
                  onFilter={setFilter}
                  mode={mode}
                  onMode={setMode}
                  showReads={showReads}
                  onShowReads={setShowReads}
                  onReturnToStories={() => {
                    clearStory();
                    onReturnToContracts();
                  }}
                  focusSelectedRoute={selection.focus}
                  onSelectRoute={selectRoute}
                  stale={!current}
                  onFocusEntity={onFocusEntity}
                  onViewConcept={onViewConcept}
                  document={model}
                />
              </details>
            )}
        </>
      )}
    </TabsContent>
  );
}
