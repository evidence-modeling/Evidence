import { applyStorySources, storySources } from '@evidence/model-core';
import type { DomainModelDocument, FulfillmentStory } from '@evidence/schema';

export function addOrderInquiry(
  document: DomainModelDocument,
  view: 'signed-order' | 'orders-and-delivery',
) {
  const order = document.stories.find(({ id }) => id === 'direct-order')!;
  const sign = order.steps.find(({ id }) => id === 'sign')!;
  const steps: FulfillmentStory['steps'] = [
    {
      id: 'signed-order',
      operation: 'read',
      activity: '核对签约订单',
      actorRef: sign.actorRef,
      scope: 'authorized',
      evidenceRef: sign.workObjectRef,
      targetRef: 'direct-order#sign',
    },
  ];
  if (view === 'orders-and-delivery') {
    const ship = order.steps.find(({ id }) => id === 'ship')!;
    steps.push(
      {
        id: 'orders',
        operation: 'list',
        activity: '列出采购订单',
        actorRef: sign.actorRef,
        scope: 'authorized',
        evidenceRef: sign.workObjectRef,
      },
      {
        id: 'delivery',
        operation: 'read',
        activity: '核对交付结果',
        actorRef: ship.actorRef,
        scope: 'authorized',
        evidenceRef: ship.workObjectRef,
        targetRef: 'direct-order#ship',
      },
    );
  }
  const sources = storySources(document);
  sources.fulfillmentStories.push({
    type: 'fulfillment_story',
    id: 'order-inquiry',
    title: '采购方核对订单',
    contextRef: order.primaryContextRef,
    inputs: {},
    prerequisites: [{ storyId: order.id }],
    steps,
  });
  applyStorySources(document, sources);
}
