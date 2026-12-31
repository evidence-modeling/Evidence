import type { Story } from '../../src/index.js';

export const xiqiao: Story[] = [
  {
    id: 'subscribe-and-read',
    title: '小林购买并阅读专栏',
    type: 'story',
    provenance: 'simulation',
    inputs: {
      reader: 'reader',
      column: 'column',
      trial: 'article',
      paid: 'article',
    },
    scenes: [
      {
        id: 'browse',
        title: '了解专栏',
        steps: [
          {
            id: 'browse',
            kind: 'reference',
            storyRef: 'browse',
            bindings: { column: 'input.column', trial: 'input.trial' },
          },
        ],
      },
      {
        id: 'decide',
        title: '决定购买',
        steps: [
          {
            id: 'decide',
            kind: 'narrative',
            text: '小林觉得内容不错，决定购买。',
          },
        ],
      },
      {
        id: 'purchase',
        title: '订阅与付款',
        steps: [
          {
            id: 'purchase',
            kind: 'reference',
            storyRef: 'purchase',
            bindings: { reader: 'input.reader', column: 'input.column' },
          },
        ],
      },
      {
        id: 'access',
        title: '开通阅读权限',
        steps: [
          {
            id: 'grant',
            kind: 'reference',
            storyRef: 'grant',
            bindings: {
              reader: 'input.reader',
              column: 'input.column',
              payment: 'purchase#paid',
              request: 'purchase#request',
            },
          },
          {
            id: 'confirm',
            kind: 'reference',
            storyRef: 'confirm',
            bindings: { request: 'purchase#request', right: 'grant#grant' },
          },
        ],
      },
      {
        id: 'reading',
        title: '阅读全文',
        steps: [
          {
            id: 'reading',
            kind: 'reference',
            storyRef: 'reading',
            bindings: {
              reader: 'input.reader',
              column: 'input.column',
              article: 'input.paid',
              right: 'grant#grant',
            },
          },
        ],
      },
    ],
  },
  {
    id: 'publish-column',
    title: '张老师发布专栏',
    type: 'story',
    provenance: 'simulation',
    inputs: {},
    scenes: [
      {
        id: 'publish',
        title: '发布专栏',
        steps: [
          {
            id: 'publish',
            kind: 'reference',
            storyRef: 'publish',
            bindings: {},
          },
        ],
      },
    ],
  },
  {
    id: 'browse',
    title: '了解专栏',
    type: 'story',
    contextRef: 'content',
    rootEntityRef: 'column',
    inputs: { column: 'column', trial: 'article' },
    scenes: [
      {
        id: 'main',
        title: '了解专栏',
        steps: [
          {
            id: 'columns',
            actorRef: 'reader',
            kind: 'operation',
            operation: { action: 'read', cardinality: 'many' },
            activity: '浏览已发布的专栏列表。',
            objectRef: 'column',
            scope: 'public',
          },
          {
            id: 'intro',
            actorRef: 'reader',
            kind: 'operation',
            operation: { action: 'read', cardinality: 'one' },
            activity: '查看选中专栏的公开介绍。',
            objectRef: 'column',
            targetRef: 'input.column',
            scope: 'public',
          },
          {
            id: 'catalog',
            actorRef: 'reader',
            kind: 'operation',
            operation: { action: 'read', cardinality: 'many' },
            activity: '查看公开目录，不包含文章正文。',
            objectRef: 'article',
            parentRef: 'input.column',
            scope: 'public',
          },
          {
            id: 'trial',
            actorRef: 'reader',
            kind: 'operation',
            operation: { action: 'read', cardinality: 'one' },
            activity: '只阅读选中专栏开放试读的文章。',
            objectRef: 'article',
            targetRef: 'input.trial',
            scope: 'authorized',
          },
        ],
      },
    ],
  },
  {
    id: 'grant',
    title: '开通阅读权限',
    type: 'story',
    contextRef: 'access',
    rootEntityRef: 'reading-right',
    inputs: {
      reader: 'reader',
      column: 'column',
      payment: 'payment',
      request: 'delivery-request',
    },
    scenes: [
      {
        id: 'main',
        title: '开通阅读权限',
        steps: [
          {
            id: 'grant',
            actorRef: 'platform',
            deniedActorRefs: ['reader'],
            kind: 'operation',
            operation: { action: 'create' },
            activity:
              '平台核对付款与履约请求，向付款对应的读者开通该专栏的阅读权益。',
            objectRef: 'reading-right',
            uses: {
              reader: 'input.reader',
              column: 'input.column',
              payment: 'input.payment',
              request: 'input.request',
            },
            expect: { status: 'active' },
          },
        ],
      },
    ],
  },
  {
    id: 'reading',
    title: '阅读全文',
    type: 'story',
    contextRef: 'content',
    rootEntityRef: 'column',
    inputs: {
      reader: 'reader',
      column: 'column',
      article: 'article',
      right: 'reading-right',
    },
    scenes: [
      {
        id: 'main',
        title: '阅读全文',
        steps: [
          {
            id: 'full',
            actorRef: 'reader',
            kind: 'operation',
            operation: { action: 'read', cardinality: 'one' },
            activity:
              '确认文章属于所选专栏，并核验当前读者对该专栏的有效权益后，读取非试读文章的全文。',
            objectRef: 'article',
            targetRef: 'input.article',
            scope: 'authorized',
            entitlementRef: 'input.right',
          },
        ],
      },
    ],
  },
  {
    id: 'publish',
    title: '发布专栏',
    type: 'story',
    contextRef: 'content',
    rootEntityRef: 'column',
    inputs: {},
    scenes: [
      {
        id: 'main',
        title: '发布专栏',
        steps: [
          {
            id: 'draft',
            actorRef: 'author',
            kind: 'operation',
            operation: { action: 'create' },
            activity: '张老师建立售价 39 元的专栏草稿。',
            objectRef: 'column',
            values: { status: 'draft', price_minor: 3900 },
          },
          {
            id: 'chapter',
            actorRef: 'author',
            kind: 'operation',
            operation: { action: 'create' },
            activity: '张老师在该草稿下添加第一章。',
            objectRef: 'article',
            parentRef: 'draft',
          },
          {
            id: 'release',
            actorRef: 'author',
            kind: 'operation',
            operation: { action: 'update', mode: 'partial' },
            activity: '专栏至少有一章后，张老师发布该专栏。',
            objectRef: 'column',
            targetRef: 'draft',
            values: { status: 'published' },
          },
        ],
      },
    ],
  },
  {
    id: 'purchase',
    title: '订阅与付款',
    type: 'story',
    contextRef: 'subscription',
    inputs: { reader: 'reader', column: 'column' },
    scenes: [
      {
        id: 'main',
        title: '订阅与付款',
        steps: [
          {
            id: 'subscribe',
            actorRef: 'reader',
            kind: 'operation',
            operation: { action: 'create' },
            activity: '小林提交对该专栏的订阅，保留成交时的价格。',
            objectRef: 'subscription',
            uses: { reader: 'input.reader', column: 'input.column' },
            values: { unit_price_minor: 3900 },
          },
          {
            id: 'bill',
            actorRef: 'platform',
            kind: 'operation',
            operation: { action: 'create' },
            activity: '平台按订阅的成交价格开具账单。',
            objectRef: 'bill',
            basedOn: ['subscribe'],
            values: { amount_minor: 3900 },
          },
          {
            id: 'paid',
            actorRef: 'platform',
            kind: 'operation',
            operation: { action: 'create' },
            activity: '平台核对到账金额后出具付款凭证。',
            objectRef: 'payment',
            basedOn: ['bill'],
            values: { amount_minor: 3900 },
          },
          {
            id: 'request',
            actorRef: 'platform',
            kind: 'operation',
            operation: { action: 'create' },
            activity: '平台根据已付款凭证发出开通请求。',
            objectRef: 'delivery-request',
            basedOn: ['paid'],
          },
          {
            id: 'order',
            actorRef: 'reader',
            kind: 'operation',
            operation: { action: 'read', cardinality: 'one' },
            activity: '小林查询本人的订阅订单，不能查看别人的订单。',
            objectRef: 'subscription',
            targetRef: 'subscribe',
            scope: 'own',
          },
        ],
      },
    ],
  },
  {
    id: 'confirm',
    title: '开通阅读权限',
    type: 'story',
    contextRef: 'subscription',
    inputs: { request: 'delivery-request', right: 'reading-right' },
    scenes: [
      {
        id: 'main',
        title: '开通阅读权限',
        steps: [
          {
            id: 'receipt',
            actorRef: 'platform',
            kind: 'operation',
            operation: { action: 'create' },
            activity:
              '平台将实际授予的阅读权益和原履约请求核对后，出具开通回执。',
            objectRef: 'delivery-receipt',
            basedOn: ['input.request'],
            uses: { right: 'input.right' },
          },
        ],
      },
    ],
  },
];
