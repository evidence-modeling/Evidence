import { applyStoryCatalog, authoredStories } from '@evidence/model-core';
import type { DomainModelDocument, Story } from '@evidence/schema';

export function addOrderInquiry(
  document: DomainModelDocument,
  view: 'signed-order' | 'orders-and-delivery',
) {
  const order = document.stories.find(({ id }) => id === 'direct-order')!;
  const sign = order.steps.find(({ id }) => id === 'sign')!;
  const steps: Story['scenes'][number]['steps'] = [
    {
      id: 'signed-order',
      kind: 'operation',
      operation: { action: 'read', cardinality: 'one' },
      activity: '核对签约订单',
      actorRef: sign.actorRef,
      scope: 'authorized',
      objectRef: sign.workObjectRef,
      targetRef: 'direct-order#sign',
    },
  ];
  if (view === 'orders-and-delivery') {
    const ship = order.steps.find(({ id }) => id === 'ship')!;
    steps.push(
      {
        id: 'orders',
        kind: 'operation',
        operation: { action: 'read', cardinality: 'many' },
        activity: '列出采购订单',
        actorRef: sign.actorRef,
        scope: 'authorized',
        objectRef: sign.workObjectRef,
      },
      {
        id: 'delivery',
        kind: 'operation',
        operation: { action: 'read', cardinality: 'one' },
        activity: '核对交付结果',
        actorRef: ship.actorRef,
        scope: 'authorized',
        objectRef: ship.workObjectRef,
        targetRef: 'direct-order#ship',
      },
    );
  }
  const sources = authoredStories(document);
  sources.push({
    type: 'story',
    id: 'order-inquiry',
    title: '采购方核对订单',
    contextRef: order.primaryContextRef,
    inputs: {},
    prerequisites: [{ storyId: order.id }],
    scenes: [{ id: 'main', title: '采购方核对订单', steps }],
  });
  applyStoryCatalog(document, sources);
}
