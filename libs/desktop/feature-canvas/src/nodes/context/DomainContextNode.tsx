import type { ContextNodeData } from '../../useReactFlowAdapter';
import { createContextStrategy } from './createContextStrategy';
import { FoldContextButton } from './ContractContextNode';

function DomainHeader({ data }: { data: ContextNodeData }) {
  return <FoldContextButton data={data} kind="domain" />;
}

export const domainContextStrategy = createContextStrategy(
  'context.domain',
  {
    fill: 'color-mix(in srgb, var(--color-domain-participant-subtle) 55%, transparent)',
    border: 'var(--color-domain-participant-border)',
  },
  DomainHeader,
);
