import { BookOpen, MessageSquare } from 'lucide-react';
import { Button, Card, DisclosureContent, cn } from '@evidence/desktop-ui-kit';
import {
  storyProjectionStepKey,
  formatBusinessTimestamp,
  type StoryReadingItem,
  type StoryProjection,
  type FlowGapSlot,
  type StoryProjectionDiff,
  type StoryScene,
} from '@evidence/model-core';
import type { ComponentProps, ReactNode, Ref } from 'react';
import type { ViewStoryConcept } from '../../model/storyLocation';
import type { RenameSemanticTerm } from './SemanticTermChip';
import type { ObserveStoryTraceHop } from './StoryAmountTrace';
import { StoryFieldReview } from './StoryFieldReview';
import { PictogramSentenceRow } from './PictogramSentenceRow';
import { StoryLensSlot } from './StoryLensSlot';
import { BusinessChangesTable, StorySceneSheet } from './StorySceneSheet';
import type { StoryEngineeringNavigation } from './StoryScriptView';
import { StepEngineeringXRay } from './StepEngineeringXRay';
import type { StorySceneFieldTracing } from './useStoryScriptFieldTracing';
import type { StoryReceiptNavigation } from './useStoryScriptReceiptNavigation';

export interface OperationDetails {
  label: string;
  storyEnd: boolean;
  business: ReactNode;
  actions: ReactNode;
  contract: ComponentProps<typeof StepEngineeringXRay>;
}

type CardProps = {
  item: Extract<StoryReadingItem, { kind: 'operation' }>;
  operation?: OperationDetails;

  last: boolean;
  id: string;
  flowId: string;
  source: StoryProjection['source'];
  frontier?: number;
  current: boolean;
  open: boolean;
  summaryRef?: Ref<HTMLButtonElement>;
  onToggle: () => void;
  tracing?: StorySceneFieldTracing;
  preview?: StoryReceiptNavigation['preview'];
  stepLabel: (scene: StoryScene) => string;
  receiptNavigation: StoryReceiptNavigation;
  assumptionCards?: ReactNode;
  needsDecision?: boolean;
  disputeCount?: number;
  diff?: StoryProjectionDiff;
  revealField?: string;
  onOpenBusiness?: () => void;
  onViewConcept?: ViewStoryConcept;
  hasConceptField?: (entityId: string, fieldName: string) => boolean;
  glossaryOpen?: boolean;
  onTraceHop?: ObserveStoryTraceHop;
  onComment?: (
    scene: StoryScene,
    fieldName?: string,
    immediate?: boolean,
  ) => void;
  onQuestion?: (scene: StoryScene, fieldName: string) => void;
  onDispute?: (scene: StoryScene, fieldName: string) => void;
  onRename?: RenameSemanticTerm;
  engineering?: boolean;
  renderEngineering?: (
    scene: StoryScene,
    navigation: StoryEngineeringNavigation,
  ) => ReactNode;
  stepBlockLabel?: (sequence: number) => string | undefined;
  renderDiagnostics?: (scene: StoryScene, blocking: boolean) => ReactNode;
  renderDisputes?: (scene: StoryScene) => ReactNode;
  renderWhatIf?: (scene: StoryScene, actions: ReactNode) => ReactNode;
  onGapSlot?: (slot: FlowGapSlot) => void;
  exampleGapRange?: { fromStep: number; toStep: number };
  systemFields?: ReadonlyMap<string, boolean>;
  onSystemFieldsChange: (state: { sceneKey: string; open: boolean }) => void;
};

function receiptContent({
  operation,
  scene,
  flowId,
  frontier,
  current,
  open,
  tracing,
  preview,
  stepLabel,
  receiptNavigation,
  assumptionCards,
  diff,
  revealField,
  onOpenBusiness,
  onViewConcept,
  hasConceptField,
  glossaryOpen,
  onTraceHop,
  onComment,
  onQuestion,
  onDispute,
  engineering,
  renderEngineering,
  renderDiagnostics,
  renderDisputes,
  renderWhatIf,
  onGapSlot,
  exampleGapRange,
  systemFields,
  onSystemFieldsChange,
}: CardProps & { scene: StoryScene; tracing: StorySceneFieldTracing }) {
  const key = storyProjectionStepKey(scene);
  const sceneKey = JSON.stringify([flowId, key]);
  const blockingDiagnostics = renderDiagnostics?.(scene, true);
  const modelingGaps =
    scene.gapSlots?.filter(
      ({ category, kind }) =>
        category === 'modeling' &&
        !(kind === 'unresolvable_derivation' && blockingDiagnostics),
    ) ?? [];
  const { selectedField, selectField, selectReceiptField, engineeringTrace } =
    tracing;
  const {
    instanceIdentifier,
    referenceCode,
    businessReferenceCode,
    businessChanges,
  } = scene.documentCard;
  const engineeringIdentifier =
    instanceIdentifier ??
    (referenceCode !== businessReferenceCode ? referenceCode : undefined);
  const { entityId } = scene.activity.workObject;
  const stepRef = scene.stepRef;
  const viewConcept =
    onViewConcept && stepRef
      ? (field?: string) =>
          onViewConcept(entityId, field, {
            flowId,
            stepKey: stepRef,
          })
      : undefined;
  const canViewField = (field: string) =>
    hasConceptField?.(entityId, field) === true;
  const selectedConceptField =
    !engineering && viewConcept && selectedField && canViewField(selectedField)
      ? (scene.documentCard.submittedFields.find(
          ({ name }) => name === selectedField,
        ) ??
        scene.documentCard.systemFields.find(
          ({ name }) => name === selectedField,
        ))
      : undefined;
  const engineeringNavigation: StoryEngineeringNavigation = {
    visible: !!engineering,
    selectedField,
    trace: engineeringTrace,
    onSelectField: selectField,
    onBackToReceipt:
      onOpenBusiness &&
      ((field) => {
        if (field) selectReceiptField(field);
        onOpenBusiness();
      }),
    onComment: onComment && ((field) => onComment(scene, field)),
    onDispute: onDispute && ((field) => onDispute(scene, field)),
    onViewConcept: viewConcept,
  };
  const actions = open && (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 [&>button]:touch-target">
      {!operation && viewConcept && (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-label={`查词典 · ${selectedConceptField?.label ?? scene.documentCard.title}`}
          onClick={() => viewConcept(selectedConceptField?.name)}
        >
          <BookOpen aria-hidden="true" data-icon="inline-start" />
          查词典
        </Button>
      )}
      <StoryFieldReview
        scene={scene}
        triggerLabel={operation ? '审阅此步' : undefined}
        engineering={!!engineering}
        selectedField={tracing.activeField}
        onViewConcept={viewConcept}
        hasConceptField={canViewField}
        glossaryOpen={glossaryOpen}
        openRequested={tracing.reviewRequested}
        onRequestHandled={tracing.onReviewHandled}
        onViewSource={tracing.viewSource}
        onTrace={tracing.traceField}
        onComment={
          onComment && ((name, immediate) => onComment(scene, name, immediate))
        }
        onQuestion={onQuestion && ((name) => onQuestion(scene, name))}
        onDispute={onDispute && ((name) => onDispute(scene, name))}
      />
      {onComment && (
        <Button
          size="xs"
          variant="ghost"
          aria-label="添加修改意见"
          onClick={() => onComment(scene)}
        >
          <MessageSquare aria-hidden="true" className="size-3.5" /> 修改意见
        </Button>
      )}
      {renderDiagnostics?.(scene, false)}
      {operation?.actions}
    </div>
  );
  return {
    blocking: !!blockingDiagnostics,
    preview: preview && (
      <div
        className="grid gap-2 px-[18px] pb-4"
        data-story-receipt-trace-preview=""
      >
        <p className="text-xs font-medium text-muted-foreground">
          关联步骤 · {stepLabel(preview.scene)}
          {preview.scene.provenance === 'simulation' && ' · 模拟样例'}
        </p>
        <StorySceneSheet
          key={JSON.stringify([
            storyProjectionStepKey(preview.scene),
            preview.field,
          ])}
          scene={preview.scene}
          compact
          selectedField={preview.field}
          defaultSystemFieldsExpanded={preview.scene.documentCard.systemFields.some(
            ({ name }) => name === preview.field,
          )}
          receiptTrace={receiptNavigation.receiptTrace(preview.scene)}
        />
      </div>
    ),
    notices: (
      <>
        {blockingDiagnostics}
        {assumptionCards}
        {renderDisputes?.(scene)}
        {frontier !== undefined &&
          scene.acceptanceStatus === 'waiting_upstream' &&
          !scene.gapSlots?.length &&
          !blockingDiagnostics && (
            <p className="text-muted-foreground">
              等待前序第 {frontier} 步补齐后再编译本步。
            </p>
          )}
        {modelingGaps.length > 0 && (
          <div role="group" aria-label="模型规范缺口" className="grid gap-2">
            {modelingGaps.map((slot) => (
              <Button
                key={slot.slotId}
                type="button"
                size="xs"
                variant="outline"
                className="h-auto justify-start whitespace-normal text-start"
                disabled={!onGapSlot}
                onClick={() => onGapSlot?.(slot)}
              >
                {slot.label} · 澄清
              </Button>
            ))}
          </div>
        )}
      </>
    ),
    selectedField,
    trace: engineeringTrace,
    onTraceComplete: tracing.onTraceComplete,
    business: (
      <div role="group" aria-label="本步字段" className="grid min-w-0 gap-2">
        <StorySceneSheet
          scene={scene}
          storyEnd={operation?.storyEnd}
          compact
          receiptTrace={receiptNavigation.receiptTrace(scene)}
          sharedModelingGaps
          diff={diff?.modifiedSteps.get(key)}
          added={diff?.addedStepKeys.has(key)}
          selectedField={selectedField}
          onSelectField={selectField}
          onSelectTraceField={engineering ? undefined : selectReceiptField}
          onTraceHop={onTraceHop}
          traceSourceAction={receiptNavigation.traceSourceAction}
          amountView={current ? receiptNavigation.amountView : undefined}
          onAmountViewChange={receiptNavigation.setAmountView}
          onTraceQuestion={
            onQuestion &&
            ((field, hop) => {
              const source = receiptNavigation.receiptForHop(hop);
              if (source && hop) onQuestion(source, hop.fieldName);
              else onQuestion(scene, field);
            })
          }
          onTraceReview={onDispute && tracing.requestReview}
          onViewConcept={viewConcept && (() => viewConcept())}
          onTrace={
            operation && (engineering || !selectedField)
              ? undefined
              : tracing.traceSelectedField
          }
          onGapSlot={onGapSlot}
          exampleGapRange={exampleGapRange}
          systemFieldsExpanded={
            ((operation || selectedField === revealField) &&
              scene.documentCard.systemFields.some(
                ({ name }) => name === selectedField,
              )) ||
            (systemFields?.get(sceneKey) ?? !!diff?.modifiedSteps.get(key))
          }
          onSystemFieldsExpandedChange={(open) => {
            if (
              operation &&
              !open &&
              selectedField &&
              scene.documentCard.systemFields.some(
                ({ name }) => name === selectedField,
              )
            )
              selectField(selectedField);
            onSystemFieldsChange({ sceneKey, open });
          }}
        />
        {operation?.business}
      </div>
    ),
    contract: open && (
      <>
        {operation ? (
          <StepEngineeringXRay
            {...engineeringNavigation}
            {...operation.contract}
            inLens
            visible={engineering}
          />
        ) : (
          (renderEngineering?.(scene, engineeringNavigation) ?? (
            <StepEngineeringXRay
              scene={scene}
              inLens
              {...engineeringNavigation}
            />
          ))
        )}
        {engineering && engineeringIdentifier && (
          <p className="shrink-0 px-1 text-xs wrap-anywhere text-muted-foreground">
            凭证实例 · <code>{engineeringIdentifier}</code>
          </p>
        )}
        {engineering && !!businessChanges?.length && (
          <BusinessChangesTable changes={businessChanges} engineering />
        )}
      </>
    ),
    actions:
      open &&
      (renderWhatIf?.(scene, actions) || (
        <footer className="flex min-h-[41px] flex-wrap items-center border-t border-border px-3">
          {actions}
        </footer>
      )),
  };
}

function operationContent({ item, operation, engineering, open }: CardProps) {
  const step = item.line!.operation!;
  const { contract, business, actions } = operation!;
  return {
    selectedField: contract.selectedField,
    business: (
      <div role="group" aria-label="本步字段" className="grid min-w-0 gap-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[13px] leading-6 wrap-anywhere empty:hidden">
          {step.description && <p>{step.description}</p>}
          {step.step.asOf && (
            <time
              className="text-xs text-muted-foreground"
              dateTime={step.step.asOf}
            >
              {formatBusinessTimestamp(step.step.asOf) ?? step.step.asOf}
            </time>
          )}
          {step.rejectionStatus !== undefined && (
            <span className="font-medium">预期拒绝</span>
          )}
        </div>
        {business}
      </div>
    ),
    contract: open && (
      <StepEngineeringXRay
        {...contract}
        inLens
        visible={!!engineering}
        readOnly={contract.readOnly ?? true}
      />
    ),
    actions: open && (
      <footer className="flex min-h-[41px] flex-wrap items-center gap-1 border-t border-border px-3">
        {actions}
      </footer>
    ),
  };
}

export function StoryOperationCard(props: CardProps) {
  const {
    item,
    operation,
    last,
    current,
    id,
    open,
    onToggle,
    summaryRef,
    engineering,
    source,
    diff,
    needsDecision,
    disputeCount,
    stepBlockLabel,
    onRename,
  } = props;
  const { scene, sequence, key: stepKey } = item;
  const key = scene && storyProjectionStepKey(scene);
  const {
    preview,
    notices,
    actions,
    blocking,
    ...lens
  }: ComponentProps<typeof StoryLensSlot> & {
    preview?: ReactNode;
    notices?: ReactNode;
    actions: ReactNode;
    blocking?: boolean;
  } = {
    engineering: !!engineering,
    ...(scene
      ? receiptContent({ ...props, scene, tracing: props.tracing! })
      : operationContent(props)),
  };
  return (
    <div
      className={cn(
        'relative ps-[42px]',
        !last &&
          "before:absolute before:start-[14px] before:top-[30px] before:h-[calc(100%+12px)] before:border-s before:border-border before:content-['']",
      )}
    >
      <span
        aria-hidden="true"
        data-story-step-index=""
        className={cn(
          'absolute start-0 top-[15px] grid size-[29px] place-items-center rounded-full border border-border bg-surface font-mono text-[11px] font-semibold tabular-nums text-muted-foreground ring-4 ring-background',
          current &&
            'border-primary bg-primary text-primary-foreground ring-accent',
        )}
      >
        {String(sequence).padStart(2, '0')}
      </span>
      <Card
        asChild
        elevation="story"
        className="scroll-mt-3 overflow-clip has-[[data-story-step-toggle]:focus-visible]:outline-2 has-[[data-story-step-toggle]:focus-visible]:outline-primary aria-[current=step]:border-primary/65 aria-[current=step]:ring-2 aria-[current=step]:ring-accent"
      >
        <section
          data-story-step={sequence}
          data-story-step-key={stepKey}
          tabIndex={-1}
          aria-current={current ? 'step' : undefined}
        >
          <PictogramSentenceRow
            scene={scene}
            operation={item.line?.operation}
            open={open}
            contentId={id}
            label={operation?.label}
            current={current}
            needsDecision={needsDecision}
            blockLabel={
              scene
                ? (stepBlockLabel?.(scene.stepIndex) ??
                  (blocking ? '交付阻断' : undefined))
                : undefined
            }
            changed={
              key !== undefined &&
              (diff?.addedStepKeys.has(key) || diff?.modifiedSteps.has(key))
            }
            disputeCount={disputeCount}
            onRename={onRename}
            editActivity={source === 'authored'}
            engineering={engineering}
            buttonRef={summaryRef}
            onToggle={onToggle}
          />
          <DisclosureContent id={id} open={open} unmount>
            {preview ?? (
              <>
                <div className="space-y-2 px-[18px] pb-4">
                  {notices}
                  <StoryLensSlot {...lens} />
                </div>
                {open && actions}
              </>
            )}
          </DisclosureContent>
        </section>
      </Card>
    </div>
  );
}
