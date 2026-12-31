type StepRef = `${string}/${string}#${string}`; // root story / reference # operation

type Access = { deniedActorRefs?: readonly string[] } & (
  | {
      scope: 'public';
      view:
        | 'published-columns'
        | 'published-intro'
        | 'published-article-metadata';
    }
  | {
      scope: 'own';
      actorRef: string;
      view: 'order';
      subscriptionFrom: StepRef;
      readerFrom: `input.${string}`; // The current reader in the business example, not a query parameter.
    }
  | { scope: 'authorized'; actorRef: string; view: 'trial-article' }
  | {
      scope: 'authorized';
      actorRef: string;
      view: 'full-text'; // Only with an active right for this reader and the article's column.
      entitlementFrom: StepRef;
    }
  | { scope: 'actor'; actorRef: string }
);

type Source =
  | Access
  | {
      scope: 'own';
      actorRef: string;
      view: 'draft-etag';
      dependency: 'strong-etag'; // The source key identifies the write that needs this read.
      deniedActorRefs?: readonly string[];
    };

export interface ExpectedOperation {
  readonly route: `${'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'} /${string}`;
  readonly operation:
    | 'list'
    | 'read'
    | 'create'
    | 'issue'
    | 'update'
    | 'replace'
    | 'delete';
  readonly resource: string;
  readonly parent?: string;
  readonly sources: Readonly<Record<StepRef, Source>>;
}

// Reviewed interface expectations for the example, not a projection from the stories.
export const operations: readonly ExpectedOperation[] = [
  {
    route: 'GET /columns',
    operation: 'list',
    resource: 'column',
    sources: {
      'subscribe-and-read/browse#columns': {
        scope: 'public',
        view: 'published-columns',
      },
    },
  },
  {
    route: 'GET /columns/{columnId}',
    operation: 'read',
    resource: 'column',
    sources: {
      'subscribe-and-read/browse#intro': {
        scope: 'public',
        view: 'published-intro',
      },
      'publish-column/publish#release': {
        scope: 'own',
        actorRef: 'author',
        view: 'draft-etag',
        dependency: 'strong-etag',
      },
    },
  },
  {
    route: 'GET /columns/{columnId}/articles',
    operation: 'list',
    resource: 'article',
    parent: 'column',
    sources: {
      'subscribe-and-read/browse#catalog': {
        scope: 'public',
        view: 'published-article-metadata',
      },
    },
  },
  {
    route: 'GET /articles/{articleId}',
    operation: 'read',
    resource: 'article',
    sources: {
      'subscribe-and-read/browse#trial': {
        scope: 'authorized',
        actorRef: 'reader',
        view: 'trial-article',
      },
      'subscribe-and-read/reading#full': {
        scope: 'authorized',
        actorRef: 'reader',
        view: 'full-text',
        entitlementFrom: 'subscribe-and-read/grant#grant',
      },
    },
  },
  {
    route: 'POST /subscriptions',
    operation: 'issue',
    resource: 'subscription',
    sources: {
      'subscribe-and-read/purchase#subscribe': {
        scope: 'actor',
        actorRef: 'reader',
      },
    },
  },
  {
    route: 'POST /subscriptions/{subscriptionId}/bills',
    operation: 'issue',
    resource: 'bill',
    parent: 'subscription',
    sources: {
      'subscribe-and-read/purchase#bill': {
        scope: 'actor',
        actorRef: 'platform',
      },
    },
  },
  {
    route: 'POST /bills/{billId}/payments',
    operation: 'issue',
    resource: 'payment',
    parent: 'bill',
    sources: {
      'subscribe-and-read/purchase#paid': {
        scope: 'actor',
        actorRef: 'platform',
      },
    },
  },
  {
    route: 'POST /payments/{paymentId}/delivery-requests',
    operation: 'issue',
    resource: 'delivery-request',
    parent: 'payment',
    sources: {
      'subscribe-and-read/purchase#request': {
        scope: 'actor',
        actorRef: 'platform',
      },
    },
  },
  {
    route: 'GET /subscriptions/{subscriptionId}',
    operation: 'read',
    resource: 'subscription',
    sources: {
      'subscribe-and-read/purchase#order': {
        scope: 'own',
        actorRef: 'reader',
        view: 'order',
        subscriptionFrom: 'subscribe-and-read/purchase#subscribe',
        readerFrom: 'input.reader',
      },
    },
  },
  {
    route: 'POST /reading-rights',
    operation: 'create',
    resource: 'reading-right',
    sources: {
      'subscribe-and-read/grant#grant': {
        scope: 'actor',
        actorRef: 'platform',
        deniedActorRefs: ['reader'],
      },
    },
  },
  {
    route: 'POST /delivery-requests/{requestId}/receipts',
    operation: 'issue',
    resource: 'delivery-receipt',
    parent: 'delivery-request',
    sources: {
      'subscribe-and-read/confirm#receipt': {
        scope: 'actor',
        actorRef: 'platform',
      },
    },
  },
  {
    route: 'POST /columns',
    operation: 'create',
    resource: 'column',
    sources: {
      'publish-column/publish#draft': { scope: 'actor', actorRef: 'author' },
    },
  },
  {
    route: 'POST /columns/{columnId}/articles',
    operation: 'create',
    resource: 'article',
    parent: 'column',
    sources: {
      'publish-column/publish#chapter': { scope: 'actor', actorRef: 'author' },
    },
  },
  {
    route: 'PATCH /columns/{columnId}',
    operation: 'update',
    resource: 'column',
    sources: {
      'publish-column/publish#release': { scope: 'actor', actorRef: 'author' },
    },
  },
];
