import { deliveryCaseSource as caseSource } from '@evidence/acceptance-compiler';
import type { LiveDeliveryPreview } from '@evidence/desktop-contracts/delivery';
import type { DomainModelDocument } from '@evidence/schema';
import { Button, TabsContent } from '@evidence/desktop-ui-kit';
import type { DeliveryConceptLookup } from '../../model/conceptNavigation';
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
  const standalone =
    model?.readStories.find((s) => s.id === activeStoryId) ??
    model?.domainStories?.find((s) => s.id === activeStoryId);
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
          {!standalone && (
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
                    analysis.preview.negativeDefenses[selection.routeId]?.find(
                      ({ id: itemId }) => itemId === id,
                    );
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
