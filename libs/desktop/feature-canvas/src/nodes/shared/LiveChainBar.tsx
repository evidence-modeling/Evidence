import { CanvasGraphStyledButton } from '../../canvasTabOrder';
import type { LiveChainStatus } from '@evidence/canvas-interaction';
import { useCanvasChainPresentation } from '../../CanvasChainPresentation';
import { chainStatusStyle } from './chainStatusStyle';

export function LiveChainBar({
  step,
  status,
}: {
  step: NonNullable<
    ReturnType<ReturnType<typeof useCanvasChainPresentation>['stepOf']>
  >;
  status: LiveChainStatus;
}) {
  const chain = useCanvasChainPresentation();
  const caseId =
    status === 'guard' || status === 'unknown'
      ? step.caseIds.find((id) => {
          const receipt = chain.snapshot?.caseReceipts[id];
          return status === 'unknown'
            ? receipt?.resultUnknown
            : receipt?.passed && (receipt.status ?? 0) >= 400;
        })
      : undefined;
  const runReceipt = caseId
    ? chain.snapshot?.caseReceipts[caseId]
    : step.receipt;
  const capturedId =
    !caseId &&
    typeof runReceipt?.body === 'object' &&
    runReceipt.body !== null &&
    'id' in runReceipt.body &&
    typeof runReceipt.body.id === 'string'
      ? runReceipt.body.id
      : undefined;
  return (
    <div
      data-live-chain-bar=""
      className="nodrag nopan relative z-2 col-start-1 row-start-2 mx-1 flex h-6 min-w-0 items-center justify-between gap-1 rounded-b border-t border-border bg-surface px-2 text-[10px] tabular-nums"
    >
      <span
        className="min-w-0 truncate font-semibold"
        style={{ color: chainStatusStyle[status][1] }}
        title={capturedId ? `捕获 ID：${capturedId}` : undefined}
      >
        {chainStatusStyle[status][0]}
        {runReceipt?.status && status !== 'async'
          ? ` · ${runReceipt.status}`
          : ''}
        {runReceipt ? ` · ${runReceipt.durationMs} ms` : ''}
        {capturedId ? ` · ${capturedId}` : ''}
      </span>
      {chain.openStep && (
        <CanvasGraphStyledButton
          size="xs"
          variant={step.receipt || !step.url ? 'outline' : 'default'}
          disabled={chain.busy}
          onClick={(event) => {
            event.stopPropagation();
            chain.openStep?.(step);
          }}
        >
          查看联调
        </CanvasGraphStyledButton>
      )}
    </div>
  );
}
