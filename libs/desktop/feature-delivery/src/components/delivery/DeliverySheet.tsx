import { useMemo, type ReactNode } from 'react';
import type { ChainStepOpenIntent } from '@evidence/desktop-contracts/chainDebug';
import type {
  AcceptanceSyncStatus,
  DeliverySyncStatus,
  DocumentationOperation,
} from '@evidence/desktop-contracts/delivery';
import { Tabs, TabsContent } from '@evidence/desktop-ui-kit';
import type { FlowFilter } from '../../model/filterFlowSpine';
import type { AcceptanceReceipts } from '../../model/acceptanceReceipts';
import type {
  ContractBrowseMode,
  ContractBrowseView,
  DeliveryOpenTarget,
} from '../../model/contractBrowser';
import type {
  ConceptSurfacePosition,
  DeliveryConceptLookup,
} from '../../model/conceptNavigation';
import {
  publicationProblem,
  type HealthAction,
} from '../../model/modelHealthFindings';
import type { DeliveryHubController } from '../../state/useDeliveryHub';
import type {
  DeliveryGeneration,
  PreflightFinding,
  PreflightStoryProgress,
} from './DeliveryPreflightBar';
import type { DeliveryFrontierTarget } from './AcceptanceFrontierBanner';
import type { DeliveryAcceptanceCaseState } from './DeliveryAcceptancePreview';
import { IncrementalDiffPanel } from './IncrementalDiffPanel';
import { DeliverySurface, DeliverySheetHeader } from './DeliverySheetFrame';
import { DeliverySheetPreflightPanel } from './DeliverySheetPreflightPanel';
import { DeliverySheetOpenApiPanel } from './DeliverySheetOpenApiPanel';
import { DeliverySheetAcceptancePanel } from './DeliverySheetAcceptancePanel';
import { useDeliverySheetNavigation } from './useDeliverySheetNavigation';
import { acceptanceCasesOf } from '../../model/acceptanceCases';

export type { DeliveryOpenTarget } from '../../model/contractBrowser';

export type DeliveryTab = 'openapi' | 'diff' | 'bruno';

export interface DeliveryConceptState {
  tab: DeliveryTab;
  mode: ContractBrowseMode;
  views: Partial<Record<ContractBrowseMode, ContractBrowseView>>;
  listPositions: Partial<Record<ContractBrowseMode, number>>;
  position: ConceptSurfacePosition;
  checksExpanded: boolean;
  acceptance: {
    storyId: string | null;
    selection: { routeId: string | null; stepRef?: string; focus?: boolean };
    negativeId?: string;
    filter: FlowFilter;
    mode: string;
    showReads?: boolean;
    compiledExpanded?: boolean;
    cases: DeliveryAcceptanceCaseState;
  };
}

export interface DeliverySheetProps<
  Finding extends PreflightFinding = PreflightFinding,
> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onViewConcept?: DeliveryConceptLookup;
  onCaptureConceptState?: (state: DeliveryConceptState) => void;
  restoreConceptState?: { requestId: number; state: DeliveryConceptState };
  returnAction?: { label: string; run: () => void };
  preserveSelectionOnOpen?: boolean;
  tab: DeliveryTab;
  onTabChange: (tab: DeliveryTab) => void;
  hub: DeliveryHubController;
  onGenerateStory?: (entityId: string, capability: string) => void;
  openDocumentation?: (target: DocumentationOperation) => Promise<void>;
  initialStoryId?: string | null;
  initialStepRef?: string | undefined;
  initialRouteId?: string;
  openTarget?: DeliveryOpenTarget;
  checkRequest?: number;
  stories?: readonly PreflightStoryProgress[];
  checkError?: string | null;
  checkCurrent?: boolean;
  checkContext?: ReactNode;
  pendingPersistence: boolean;
  externalChange: boolean;
  sync?: DeliverySyncStatus | null;
  acceptance?: AcceptanceSyncStatus | null;
  regeneration?: { run?: () => void; error?: string };
  findings?: readonly Finding[];
  checking?: boolean;
  onCheck?: () => void;
  onHealthAction?: (action: HealthAction, finding: Finding) => void;
  onReviewAssumption?: (finding: Finding) => void;
  canLocate?: (finding: Finding) => boolean;
  canDebug?: (finding: Finding) => boolean;
  canRestore?: boolean;
  preflightInitiallyExpanded?: boolean;
  busy?: boolean;
  onRepairBlockers?: () => void;
  renderScenarioAction?: (storyId: string | null) => ReactNode;
  onFocusEntity?: (entityRef: string, lens?: 'engineering') => void;
  onLocateEntity?: (id: string) => void;
  onLocateStory?: (
    flowId: string,
    stepRef?: string,
    fieldName?: string,
  ) => void;
  onDebugStep?: (
    flowId: string,
    intent: ChainStepOpenIntent,
    source: 'openapi' | 'bruno',
  ) => void;
  acceptanceReceipts?: AcceptanceReceipts | null;
  onJumpToFrontier?: (target: DeliveryFrontierTarget) => void;
}

export function DeliverySheet<Finding extends PreflightFinding>({
  open,
  onOpenChange,
  onCloseAutoFocus,
  onViewConcept,
  onCaptureConceptState,
  restoreConceptState,
  returnAction,
  preserveSelectionOnOpen,
  openTarget,
  checkRequest,
  stories,
  checkError,
  checkCurrent,
  checkContext,
  hub,
  onGenerateStory,
  openDocumentation,
  tab,
  onTabChange,
  initialStoryId,
  initialStepRef,
  initialRouteId,
  pendingPersistence,
  externalChange,
  sync,
  acceptance,
  regeneration,
  findings,
  checking,
  onCheck,
  onHealthAction,
  onReviewAssumption,
  canLocate,
  canDebug,
  canRestore,
  preflightInitiallyExpanded,
  busy,
  onRepairBlockers,
  renderScenarioAction,
  onFocusEntity,
  onLocateEntity,
  onLocateStory,
  onDebugStep,
  acceptanceReceipts,
  onJumpToFrontier,
}: DeliverySheetProps<Finding>) {
  const model = hub.session?.getDocument();
  const { analysis } = hub;
  const current = analysis !== null && !hub.loading && !hub.stale && !hub.error;
  const allowDebug = current && !pendingPersistence && !externalChange;
  const allowLocation = current && !externalChange;
  const receipts = allowDebug ? acceptanceReceipts : null;
  const service = useMemo(
    () =>
      open && receipts && analysis
        ? acceptanceCasesOf(analysis, {
            storyId: receipts.flowId,
            receipts,
            filter: 'all',
            document: model,
          }).cases
        : undefined,
    [open, receipts, analysis, model],
  );
  let generation: DeliveryGeneration | undefined;
  if (externalChange || pendingPersistence) {
    generation = { kind: externalChange ? 'conflict' : 'unsaved' };
  } else if (sync?.kind === 'running' || acceptance?.kind === 'running') {
    generation = { kind: 'running' };
  } else if (sync?.kind === 'failed' || acceptance?.kind === 'failed') {
    generation = {
      kind: 'failed',
      run: busy ? undefined : regeneration?.run,
      error: regeneration?.error,
    };
  } else if (
    sync?.kind === 'synced' &&
    (acceptance?.kind === 'synced' || acceptance?.kind === 'empty')
  ) {
    generation = { kind: 'updated' };
  } else if (sync?.kind === 'synced') {
    generation = { kind: 'contract' };
  }
  const status = hub.error
    ? '投影失败'
    : !current
      ? '正在投影当前模型…'
      : externalChange
        ? '检测到磁盘变更'
        : pendingPersistence
          ? '模型尚未写入磁盘 · 内存预览'
          : `${analysis.reviewRoutes.length} 条接口 · ${analysis.uncoveredCapabilities.length} 项缺口`;
  const revealEntity =
    current && !externalChange ? (onFocusEntity ?? onLocateEntity) : undefined;
  const locateEntity = onLocateEntity ?? onFocusEntity;
  const {
    checks,
    scroll,
    contract,
    diff,
    acceptance: acceptanceNavigation,
    changeTab,
    openArtifact,
    openPreflightAcceptance,
    openContractAcceptance,
    viewConcept,
  } = useDeliverySheetNavigation({
    open,
    tab,
    onTabChange,
    onViewConcept,
    onCaptureConceptState,
    restoreConceptState,
    preserveSelectionOnOpen,
    openTarget,
    checkRequest,
    initialStoryId,
    initialStepRef,
    initialRouteId,
    preflightInitiallyExpanded,
    current,
    allowLocation,
    model,
    session: hub.session,
  });

  return (
    <DeliverySurface {...{ open, onOpenChange, onCloseAutoFocus }}>
      <Tabs
        aria-label="交付中心"
        activationMode="manual"
        value={tab}
        onValueChange={changeTab}
        className="@container/delivery-main flex min-h-0 flex-1 flex-col gap-0"
      >
        <DeliverySheetHeader
          returnAction={returnAction}
          sync={sync}
          acceptance={acceptance}
          analysis={analysis}
          status={status}
          current={current}
          allowDebug={allowDebug}
          projection={hub}
          revealEntity={revealEntity}
          onDismissChecks={() => checks.onExpandedChange(false)}
        />
        <div
          ref={scroll.attachScrollRoot}
          onScroll={scroll.rememberPosition}
          className="min-h-0 flex-1 scroll-pb-16 overflow-y-auto overscroll-contain"
          data-delivery-scroll
          data-concept-scroll="delivery"
        >
          <DeliverySheetPreflightPanel
            {...checks}
            analysis={analysis}
            projectionError={hub.error}
            current={current}
            allowDebug={allowDebug}
            allowLocation={allowLocation}
            findings={findings}
            checking={checking ?? hub.loading}
            ready={allowDebug && checkCurrent === true}
            service={allowDebug ? service : null}
            showRetry={!!regeneration}
            stories={stories}
            onAcceptance={current ? openPreflightAcceptance : undefined}
            checkError={checkError}
            checkContext={checkContext}
            busy={busy}
            onCheck={onCheck ?? (() => hub.refresh?.())}
            generation={generation}
            publication={
              findings?.find(({ category }) => category === 'generation') ??
              publicationProblem(sync, acceptance)
            }
            onRepairBlockers={onRepairBlockers}
            onHealthAction={onHealthAction}
            onReviewAssumption={
              !externalChange ? onReviewAssumption : undefined
            }
            canLocate={canLocate}
            canDebug={canDebug}
            canRestore={canRestore}
          />
          <DeliverySheetOpenApiPanel
            active={tab === 'openapi'}
            analysis={analysis}
            current={current}
            externalChange={externalChange}
            contract={contract}
            session={hub.session}
            implementationContext={hub.implementationContext}
            onGenerate={onGenerateStory}
            openDocumentation={allowLocation ? openDocumentation : undefined}
            disabled={!allowDebug}
            onOpenAcceptance={openContractAcceptance}
            onLocateStory={allowLocation ? onLocateStory : undefined}
            onFocusEntity={revealEntity}
            onViewConcept={viewConcept}
            onDebugStep={
              onDebugStep &&
              ((id, intent) => onDebugStep(id, intent, 'openapi'))
            }
            acceptanceReceipts={receipts}
          />
          <TabsContent value="diff" hidden={tab !== 'diff'}>
            {analysis && (
              <IncrementalDiffPanel
                analysis={analysis}
                stale={!current}
                disabled={!allowLocation}
                onFocusEntity={locateEntity}
                onLocateStory={onLocateStory}
                {...diff}
                modelDiff={hub.modelDiff}
                contractBaseline={hub.contractBaseline}
                heading={<h2 className="font-semibold">会话增量变更</h2>}
              />
            )}
          </TabsContent>
          <DeliverySheetAcceptancePanel
            active={tab === 'bruno'}
            visible={tab === 'bruno' && open && !checks.expanded}
            analysis={analysis}
            model={model}
            current={current}
            allowLocation={allowLocation}
            allowDebug={allowDebug}
            navigation={acceptanceNavigation}
            onReturnToContracts={() => openArtifact('openapi')}
            onReviewOperation={(target) => {
              contract.onNavigate('stories', target);
              openArtifact('openapi');
            }}
            onJumpToFrontier={onJumpToFrontier}
            renderScenarioAction={renderScenarioAction}
            onDebugStep={onDebugStep}
            acceptanceReceipts={receipts}
            onFocusEntity={revealEntity}
            onViewConcept={viewConcept}
          />
        </div>
      </Tabs>
    </DeliverySurface>
  );
}
