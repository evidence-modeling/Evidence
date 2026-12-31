import { useMemo, useState } from 'react';
import type { LiveDeliveryPreview } from '@evidence/desktop-contracts/delivery';
import { auditUnpairedRequests } from '@evidence/model-core';
import type { EditorClient } from '@evidence/model-session/view';
import type { DomainModelDocument } from '@evidence/schema';
import { Button } from '@evidence/desktop-ui-kit';
import type {
  ContractBrowseMode,
  DeliveryOpenTarget,
} from '../../model/contractBrowser';
import { StoryDeleteDialog } from './StoryDeleteDialog';

export function StoryGapCoverage({
  uncoveredCapabilities,
  reviewRoutes,
  document,
  context,
  disabled,
  onGenerate,
}: {
  uncoveredCapabilities: LiveDeliveryPreview['uncoveredCapabilities'];
  reviewRoutes: LiveDeliveryPreview['reviewRoutes'];
  document?: DomainModelDocument;
  context?: string;
  disabled: boolean;
  onGenerate?: (entity: string, capability: string) => void;
}) {
  const gaps = uncoveredCapabilities.filter(
    (gap) => !context || gap.contextRef === context,
  );
  const missing = useMemo(
    () =>
      document
        ? auditUnpairedRequests(document).filter(({ entityId }) =>
            reviewRoutes.some(
              (item) =>
                item.entityRef === entityId &&
                (!context || context === item.contextRef),
            ),
          )
        : [],
    [reviewRoutes, document, context],
  );
  const generate = (entity: string, capability: string) => (
    <Button
      variant="outline"
      size="xs"
      disabled={disabled || !onGenerate}
      onClick={() => onGenerate?.(entity, capability)}
    >
      AI 生成故事
    </Button>
  );
  return (
    <details
      open
      className="rounded-lg border border-border bg-surface px-3 py-2"
    >
      <summary className="cursor-pointer font-semibold">
        <span>缺口雷达</span> · {gaps.length + missing.length}
      </summary>
      {missing.map((item) => (
        <div key={item.entityId} className="space-y-2 py-2">
          <p>{item.message}</p>
          {generate(item.entityId, item.message)}
        </div>
      ))}
      {gaps.map((gap) => (
        <div key={gap.id} className="space-y-2 border-b border-border py-2">
          <p>{gap.summary}</p>
          <code className="block text-muted-foreground [overflow-wrap:anywhere]">
            {gap.method} {gap.path}
          </code>
          {generate(gap.entityRef, `${gap.method} ${gap.path} ${gap.summary}`)}
        </div>
      ))}
      {!gaps.length && !missing.length && (
        <p className="mt-2 text-muted-foreground">
          当前活跃节点没有未覆盖能力。
        </p>
      )}
    </details>
  );
}

export function StoryGapStoryManagement({
  names,
  storyId,
  analysis,
  document,
  session,
  disabled,
  onNavigate,
}: {
  names: ReadonlyMap<string, string>;
  storyId?: string;
  analysis: LiveDeliveryPreview;
  document?: DomainModelDocument;
  session?: EditorClient;
  disabled: boolean;
  onNavigate: (mode: ContractBrowseMode, target: DeliveryOpenTarget) => void;
}) {
  const [deleting, setDeleting] = useState<{
    id: string;
    document: DomainModelDocument;
  }>();
  return (
    <>
      <details
        open
        className="rounded-lg border border-border bg-surface px-3 py-2"
      >
        <summary className="cursor-pointer font-semibold">故事管理</summary>
        {document &&
          [...names].map(([id, title]) => (
            <div key={id} className="flex items-center gap-1">
              <button
                type="button"
                aria-pressed={id === storyId}
                className="min-w-0 flex-1 py-1.5 text-left [overflow-wrap:anywhere] hover:underline"
                onClick={() => onNavigate('stories', { storyId: id })}
              >
                {title}
              </button>
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                aria-label={`删除故事 ${title}`}
                onClick={() => setDeleting({ id, document })}
              >
                删除
              </Button>
            </div>
          ))}
      </details>
      {deleting && session && (
        <StoryDeleteDialog
          storyId={deleting.id}
          document={deleting.document}
          session={session}
          analysis={analysis}
          disabled={disabled}
          onClose={() => setDeleting(undefined)}
        />
      )}
    </>
  );
}
