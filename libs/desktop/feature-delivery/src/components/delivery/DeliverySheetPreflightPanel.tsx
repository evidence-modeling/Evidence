import type { Ref } from 'react';
import type { LiveDeliveryPreview } from '@evidence/desktop-contracts/delivery';
import type { DeliverySheetProps } from './DeliverySheet';
import {
  DeliveryPreflightBar,
  type DeliveryGeneration,
  type PreflightFinding,
} from './DeliveryPreflightBar';

export function DeliverySheetPreflightPanel<Finding extends PreflightFinding>({
  analysis,
  projectionError,
  current,
  allowDebug,
  allowLocation,
  expanded,
  onExpandedChange,
  triggerRef,
  findings,
  checking,
  ready,
  stories,
  onAcceptance,
  checkError,
  checkContext,
  busy,
  onCheck,
  generation,
  publication,
  onRepairBlockers,
  onHealthAction,
  canLocate,
  canDebug,
  canRestore,
}: Pick<
  DeliverySheetProps<Finding>,
  | 'findings'
  | 'stories'
  | 'checkError'
  | 'checkContext'
  | 'busy'
  | 'onRepairBlockers'
  | 'onHealthAction'
  | 'canLocate'
  | 'canDebug'
  | 'canRestore'
> & {
  analysis: LiveDeliveryPreview | null;
  projectionError: string | null;
  current: boolean;
  allowDebug: boolean;
  allowLocation: boolean;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  triggerRef: Ref<HTMLButtonElement>;
  checking: boolean;
  generation?: DeliveryGeneration;
  publication?: PreflightFinding;
  ready: boolean;
  onAcceptance?: (storyId: string) => void;
  onCheck: () => void;
}) {
  const fallbackFindings: PreflightFinding[] =
    current && !findings
      ? (analysis?.issues ?? [])
          .filter(({ severity }) => severity === 'block')
          .map(({ issueId }) => ({
            id: issueId,
            label: '接口契约有一项检查待处理。',
            blocking: true,
          }))
      : [];
  const preflight = {
    checking,
    ready,
    expanded,
    onExpandedChange,
    triggerRef,
    stories,
    onAcceptance,
    error: checkError,
    context: checkContext,
    busy: busy || !allowDebug,
    onCheck,
    generation,
    publication,
    onRepairBlockers: allowDebug ? onRepairBlockers : undefined,
  };
  return (
    <>
      {findings ? (
        <DeliveryPreflightBar
          {...preflight}
          findings={findings}
          onAction={
            allowLocation && onHealthAction
              ? (action, finding) => {
                  if (action === 'locate' || allowDebug)
                    onHealthAction(action, finding);
                }
              : undefined
          }
          canLocate={allowLocation ? canLocate : undefined}
          canDebug={allowDebug ? canDebug : undefined}
          canRestore={allowDebug && canRestore}
        />
      ) : (
        <DeliveryPreflightBar {...preflight} findings={fallbackFindings} />
      )}
      {projectionError && (
        <div className="flex items-start gap-3 bg-destructive-subtle px-4 py-2 text-xs text-destructive">
          <p role="alert" className="whitespace-pre-wrap">
            {projectionError}
          </p>
        </div>
      )}
      {!current && analysis && (
        <p className="bg-warning-subtle px-4 py-1 text-xs text-warning">
          当前显示上一次投影。当前投影完成后可复制、定位或联调。
        </p>
      )}
      {!analysis && !projectionError && (
        <p className="p-4 text-xs text-muted-foreground">正在生成接口预览…</p>
      )}
    </>
  );
}
