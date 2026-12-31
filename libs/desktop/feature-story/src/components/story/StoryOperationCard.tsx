import {
  useId,
  useState,
  type ComponentProps,
  type ReactNode,
  type Ref,
} from 'react';
import { ChevronDown } from 'lucide-react';
import type { StoryScene } from '@evidence/model-core';
import { StoryScriptSceneCard } from './StoryScriptSceneCard';
import { StorySceneSheet } from './StorySceneSheet';
import { PictogramSentenceRow } from './PictogramSentenceRow';
import { SemanticTermChip } from './SemanticTermChip';
import { StepEngineeringXRay } from './StepEngineeringXRay';

type Contract = ComponentProps<typeof StepEngineeringXRay>;

/** A source occurrence can describe a query or an expected refusal without issuing a receipt. */
export function StoryOperationCard({
  receipt,
  sequence,
  last,
  storyEnd,
  stepKey,
  actor,
  verb,
  object,
  evidence,
  label,
  current,
  open,
  onToggle,
  summaryRef,
  engineering,
  business,
  actions,
  contract,
}: {
  receipt?: StoryScene;
  sequence: number;
  last: boolean;
  storyEnd: boolean;
  stepKey: string;
  actor: string;
  verb: string;
  object: string;
  evidence: boolean;
  label: string;
  current: boolean;
  open: boolean;
  onToggle: () => void;
  summaryRef?: Ref<HTMLButtonElement>;
  engineering: boolean;
  business: ReactNode;
  actions: ReactNode;
  contract: Contract;
}) {
  const id = useId();
  const [systemOpen, setSystemOpen] = useState(false);
  const { selectedField, onSelectField } = contract;
  return (
    <StoryScriptSceneCard
      index={sequence - 1}
      sequence={sequence}
      stepKey={stepKey}
      current={current}
      last={last}
      id={id}
      open={open}
      summary={
        receipt ? (
          <PictogramSentenceRow
            scene={receipt}
            open={open}
            contentId={id}
            buttonRef={summaryRef}
            onToggle={onToggle}
            label={label}
            current={current}
          />
        ) : (
          <button
            type="button"
            data-story-step-toggle=""
            ref={summaryRef}
            aria-label={label}
            aria-current={current ? 'step' : undefined}
            aria-expanded={open}
            aria-controls={id}
            onClick={onToggle}
            className="flex min-h-[58px] w-full flex-wrap items-center gap-x-2 gap-y-1 px-[17px] py-2 text-start text-[13px] wrap-anywhere hover:bg-muted/50 focus-visible:outline-none"
          >
            <SemanticTermChip label={actor} tone="role" sentence />
            {verb}
            <SemanticTermChip
              label={object}
              tone={evidence ? 'evidence' : 'participant'}
              sentence
            />
            <ChevronDown
              aria-hidden="true"
              className={
                open
                  ? 'size-3.5 rotate-180 text-muted-foreground'
                  : 'size-3.5 text-muted-foreground'
              }
            />
          </button>
        )
      }
      engineering={engineering}
      selectedField={selectedField}
      business={
        <div role="group" aria-label="本步字段" className="grid min-w-0 gap-2">
          {receipt && (
            <StorySceneSheet
              compact
              storyEnd={storyEnd}
              scene={receipt}
              systemFieldsExpanded={
                systemOpen ||
                receipt.documentCard.systemFields.some(
                  ({ name }) => name === selectedField,
                )
              }
              onSystemFieldsExpandedChange={(expanded) => {
                setSystemOpen(expanded);
                if (
                  !expanded &&
                  selectedField &&
                  receipt.documentCard.systemFields.some(
                    ({ name }) => name === selectedField,
                  )
                )
                  onSelectField?.(selectedField);
              }}
              selectedField={selectedField}
              onSelectField={onSelectField}
              onSelectTraceField={onSelectField}
            />
          )}
          {business}
        </div>
      }
      contract={
        <StepEngineeringXRay
          {...contract}
          inLens
          visible={engineering}
          readOnly={contract.readOnly ?? true}
        />
      }
      actions={
        <footer className="flex min-h-[41px] flex-wrap items-center gap-1 border-t border-border px-3">
          {actions}
        </footer>
      }
    />
  );
}
