import { applyStoryCatalog, authoredStories } from '@evidence/model-core';
import type { DomainModelDocument, Story } from '@evidence/schema';

export function addOrderInquiry(
  document: DomainModelDocument,
  view: 'signed-order' | 'orders-and-delivery',
) {
  const order = document.stories.find(({ id }) => id === 'direct-order')!;
  const operations = order.scenes.flatMap((scene) => scene.steps);
  const sign = operations.find(({ id }) => id === 'sign')!;
  if (sign.kind !== 'operation') throw Error('Missing sign operation');
  const steps: Story['scenes'][number]['steps'] = [
    {
      id: 'signed-order',
      kind: 'operation',
      operation: { action: 'read', cardinality: 'one' },
      activity: '核对签约订单',
      actorRef: sign.actorRef,
      scope: 'authorized',
      objectRef: sign.objectRef,
      targetRef: 'direct-order#sign',
    },
  ];
  if (view === 'orders-and-delivery') {
    const ship = operations.find(({ id }) => id === 'ship')!;
    if (ship.kind !== 'operation') throw Error('Missing ship operation');
    steps.push(
      {
        id: 'orders',
        kind: 'operation',
        operation: { action: 'read', cardinality: 'many' },
        activity: '列出采购订单',
        actorRef: sign.actorRef,
        scope: 'authorized',
        objectRef: sign.objectRef,
      },
      {
        id: 'delivery',
        kind: 'operation',
        operation: { action: 'read', cardinality: 'one' },
        activity: '核对交付结果',
        actorRef: ship.actorRef,
        scope: 'authorized',
        objectRef: ship.objectRef,
        targetRef: 'direct-order#ship',
      },
    );
  }
  const sources = authoredStories(document);
  sources.push({
    type: 'story',
    id: 'order-inquiry',
    title: '采购方核对订单',
    contextRef: order.contextRef,
    inputs: {},
    prerequisites: [{ storyId: order.id }],
    scenes: [{ id: 'main', title: '采购方核对订单', steps }],
  });
  applyStoryCatalog(document, sources);
}
