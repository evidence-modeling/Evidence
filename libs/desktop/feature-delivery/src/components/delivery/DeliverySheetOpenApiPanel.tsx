import type { ComponentProps } from 'react';
import type { LiveDeliveryPreview } from '@evidence/desktop-contracts/delivery';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  TabsContent,
} from '@evidence/desktop-ui-kit';
import { DeliveryCopyButton } from './DeliveryCopyButton';
import { StoryGapRadar } from './StoryGapRadar';

type RadarProps = ComponentProps<typeof StoryGapRadar>;

function OpenApiActions({
  analysis,
  current,
  externalChange,
}: {
  analysis: LiveDeliveryPreview | null;
  current: boolean;
  externalChange: boolean;
}) {
  return (
    <>
      <Dialog>
        <DialogTrigger asChild>
          <Button size="xs" variant="outline" disabled={!current}>
            查看 JSON
          </Button>
        </DialogTrigger>
        <DialogContent className="flex max-h-[85vh] w-[min(90vw,65rem)] max-w-none flex-col">
          <DialogTitle>完整 OpenAPI JSON</DialogTitle>
          <DialogDescription>当前模型的只读 OpenAPI 3.1 契约</DialogDescription>
          <pre
            tabIndex={0}
            className="min-h-0 overflow-auto rounded-md bg-muted p-3 text-xs"
          >
            <code>{analysis && JSON.stringify(analysis.openapi, null, 2)}</code>
          </pre>
        </DialogContent>
      </Dialog>
      <DeliveryCopyButton
        label="复制 OpenAPI"
        success="已复制 OpenAPI"
        getText={
          analysis && current && !externalChange
            ? () => JSON.stringify(analysis.openapi, null, 2)
            : undefined
        }
      />
    </>
  );
}

export function DeliverySheetOpenApiPanel({
  active,
  analysis,
  current,
  externalChange,
  contract,
  ...radar
}: Omit<
  RadarProps,
  'analysis' | 'stale' | 'actions' | keyof ContractNavigation
> & {
  active: boolean;
  analysis: LiveDeliveryPreview | null;
  current: boolean;
  externalChange: boolean;
  contract: ContractNavigation;
}) {
  const contractActions = active ? (
    <OpenApiActions {...{ analysis, current, externalChange }} />
  ) : undefined;
  return (
    <TabsContent value="openapi" hidden={!active}>
      {!analysis && active && (
        <div className="flex items-center justify-end gap-2 border-b border-border px-5 py-2">
          {contractActions}
        </div>
      )}
      {analysis && (
        <StoryGapRadar
          {...contract}
          {...radar}
          analysis={analysis}
          stale={!current}
          actions={contractActions}
        />
      )}
    </TabsContent>
  );
}

type ContractNavigation = Pick<
  RadarProps,
  'mode' | 'onMode' | 'view' | 'onView' | 'onNavigate' | 'listPositions'
>;
