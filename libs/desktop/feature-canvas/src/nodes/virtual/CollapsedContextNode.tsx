import type { NodeProps } from '@xyflow/react';
import { useCanvasInteraction } from '../../CanvasInteractionContext';
import { CATEGORY_TOKENS } from '../../colors';
import type { CollapsedContextFlowNode } from '../../useReactFlowAdapter';
import { EntityNodeShell } from '../shared/EntityNodeShell';
import { createEntityStrategy } from '../shared/createEntityStrategy';

const compact = createEntityStrategy('virtual.collapsed_context', {
  diagramType: 'Context',
  token: CATEGORY_TOKENS.role,
});

function CollapsedContextNode(props: NodeProps<CollapsedContextFlowNode>) {
  const { data } = props;
  const { graph, placeholders } = useCanvasInteraction();
  const summary = placeholders?.get(data.node.nodeId)?.[0];
  if (!summary?.kind) return <compact.component {...props} />;
  const label =
    summary.kind === 'domain'
      ? '领域'
      : summary.kind === 'pre_contract'
        ? '签约前渠道'
        : graph.document.manifest.entryContextRefs.includes(summary.contextId)
          ? '核心合同'
          : '支撑合同';
  return (
    <EntityNodeShell
      data={data}
      capabilities={compact.capabilities}
      presentation={{ ...compact.presentation, token: CATEGORY_TOKENS.context }}
      content={() => ({
        children: (
          <div className="w-full min-w-0 space-y-1 px-2 text-left text-[11px] leading-tight">
            <p className="font-semibold text-secondary-foreground">{label}</p>
            {!!summary.rows?.length && (
              <dl className="space-y-1">
                {summary.rows.map(({ label: heading, values }) => (
                  <div key={heading} className="flex min-w-0 gap-2">
                    <dt className="shrink-0 text-muted-foreground">
                      {heading}
                    </dt>
                    <dd
                      className="min-w-0 line-clamp-2 text-foreground"
                      title={values.join('、')}
                    >
                      {values.join('、')}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        ),
      })}
    />
  );
}

export const collapsedContextStrategy = {
  ...compact,
  component: CollapsedContextNode,
};
