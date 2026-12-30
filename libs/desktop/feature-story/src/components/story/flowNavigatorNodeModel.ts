export type FlowNavigatorNodeKind =
  | 'business-source'
  | 'domain-source'
  | 'fulfillment-source'
  | 'journey'
  | 'flow'
  | 'supporting';

export type FlowNavigatorNode = {
  key: string;
  kind: FlowNavigatorNodeKind;
  label: string;
  parentKey?: string;
  selected?: boolean;
  expandable?: boolean;
  engineeringOnly?: boolean;
  sourceId?: string;
};

export function createFlowNavigatorNode(
  kind: FlowNavigatorNodeKind,
  id: string,
  label: string,
  options: Omit<FlowNavigatorNode, 'key' | 'kind' | 'label'> = {},
): FlowNavigatorNode {
  return { key: `${kind}:${id}`, kind, label, ...options };
}
