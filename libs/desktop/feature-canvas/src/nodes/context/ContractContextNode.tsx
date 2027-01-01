import { CanvasGraphStyledButton } from '../../canvasTabOrder';
import { useCanvasInteraction } from '../../CanvasInteractionContext';
import type { ContextNodeData } from '../../useReactFlowAdapter';
import { contextPaper, createContextStrategy } from './createContextStrategy';

export function FoldContextButton({
  data,
  kind = 'contract',
}: {
  data: ContextNodeData;
  kind?: 'contract' | 'channel' | 'domain';
}) {
  const { onFoldContext } = useCanvasInteraction();
  if (data.outOfScope || !onFoldContext) return null;
  const foldLabel =
    kind === 'domain'
      ? '收起领域'
      : kind === 'channel'
        ? '收起渠道'
        : '收起合同';
  return (
    <CanvasGraphStyledButton
      type="button"
      size="xs"
      variant="outline"
      className="nodrag nopan pointer-events-auto"
      data-context-toggle={data.contextId}
      aria-expanded={true}
      aria-label={`${foldLabel}：${data.label}`}
      onClick={(event) => {
        event.stopPropagation();
        onFoldContext(data.contextId, true);
      }}
    >
      {foldLabel}
    </CanvasGraphStyledButton>
  );
}

export const contractContextStrategy = createContextStrategy(
  'context.contract',
  contextPaper,
  FoldContextButton,
);
