import type { DomainModelDocument, OperationStep } from '@evidence/schema';
import {
  addPaymentFulfillment,
  createProcurementBaseModel,
} from './procurement.js';

export const EXAMPLE_AS_OF = '2026-03-31T10:00:00Z';
/** Full model examples also remain valid OpenAPI request/response documentation. */
export const createAcceptanceModel = (): DomainModelDocument => {
  const model = addPaymentFulfillment(createProcurementBaseModel());
  // Several requests can belong to one agreement: the confirmation must capture requestId.
  model.relationships.find(
    (edge) =>
      edge.sourceRef === '186b3e07-8be8-5cea-ad93-f899c416d066' &&
      edge.targetRef === '99473381-f84a-57cd-a9e8-8d41c8866698',
  )!.sourceCardinality = { min: 0, max: 'many' };
  const step = (
    id: string,
    sequence: number,
    actorRef: string,
    activity: string,
    objectRef: string,
    values: Record<string, unknown>,
    basedOn: string[] = [],
  ) =>
    ({
      kind: 'operation',
      operation: { action: 'create' },
      id,
      sequence,
      actorRef,
      activity,
      objectRef,
      values,
      asOf: EXAMPLE_AS_OF,
      basedOn,
    }) satisfies OperationStep;
  const payment = {
    type: 'story' as const,
    id: 'payment',
    kind: 'primary' as const,
    inputs: {},
    contextRef: 'e0d0675e-06b3-5915-af89-0107287723fe',
    title: '采购付款',
    scenes: [
      {
        id: 'main',
        title: '采购付款',
        steps: [
          step(
            'signed',
            1,
            '60db6e9d-fb72-5844-a565-ecfdfeabe61b',
            '签署',
            '99473381-f84a-57cd-a9e8-8d41c8866698',
            {
              id: 'agreement-001',
            },
          ),
          step(
            'requested',
            2,
            '49cf3b57-b5d5-5982-a5a6-dda759fc3da4',
            '发起',
            '186b3e07-8be8-5cea-ad93-f899c416d066',
            {
              id: 'request-001',
              quantity: 10,
              unit_price: 50,
              expired_at: '2026-04-01T10:00:00Z',
            },
            ['signed'],
          ),
          step(
            'confirmed',
            3,
            '60db6e9d-fb72-5844-a565-ecfdfeabe61b',
            '确认',
            '462c8452-5d3d-53b2-a9a6-e4450c3c83f1',
            {
              id: 'confirmation-001',
            },
            ['requested'],
          ),
        ],
      },
    ],
  };
  const [agreement, request, confirmation] = payment.scenes[0]!.steps;
  model.stories.push(payment, {
    type: 'story',
    inputs: {},
    id: 'read.payment',
    title: '核对采购与付款',
    origin: 'authored',
    contextRef: payment.contextRef,
    prerequisites: [{ storyId: payment.id }],
    scenes: [
      {
        id: 'main',
        title: '核对采购与付款',
        steps: [
          {
            id: 'agreement',
            sequence: 1,
            actorRef: agreement!.actorRef,
            activity: 'agreement',
            kind: 'operation',
            operation: { action: 'read', cardinality: 'one' },
            scope: 'authorized',
            objectRef: agreement!.objectRef,
            readKind: 'canonical_detail',
            targetRef: 'payment#signed',
          },
          {
            id: 'ledger',
            sequence: 2,
            actorRef: request!.actorRef,
            activity: 'ledger',
            kind: 'operation',
            operation: { action: 'read', cardinality: 'many' },
            scope: 'authorized',
            objectRef: request!.objectRef,
            readKind: 'contextual_collection',
            parentRef: 'payment#signed',
          },
          {
            id: 'request',
            sequence: 3,
            actorRef: request!.actorRef,
            activity: 'request',
            kind: 'operation',
            operation: { action: 'read', cardinality: 'one' },
            scope: 'authorized',
            objectRef: request!.objectRef,
            readKind: 'canonical_detail',
            targetRef: 'payment#requested',
          },
          {
            id: 'confirmation',
            sequence: 4,
            actorRef: confirmation!.actorRef,
            activity: 'confirmation',
            kind: 'operation',
            operation: { action: 'read', cardinality: 'one' },
            scope: 'authorized',
            objectRef: confirmation!.objectRef,
            readKind: 'canonical_detail',
            targetRef: 'payment#confirmed',
          },
        ],
      },
    ],
  });
  return model;
};
