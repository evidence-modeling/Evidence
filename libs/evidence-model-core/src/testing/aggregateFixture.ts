import {
  createEmptyDomainModel,
  type DomainModelDocument,
  type ParticipantAccess,
} from '@evidence/schema';
import { expandWriteRoles } from '../model/participantAccess.js';
export const catalogIds = {
  context: '12345678-1234-4234-8234-123456789001',
  publisher: '12345678-1234-4234-8234-123456789002',
  chapter: '12345678-1234-4234-8234-123456789003',
  admin: '12345678-1234-4234-8234-123456789004',
  ops: '12345678-1234-4234-8234-123456789005',
};
export function createCatalogModel(
  queries: {
    publisher?: ParticipantAccess[];
    chapter?: ParticipantAccess[];
  } = {},
): DomainModelDocument {
  const { context, publisher, chapter, admin, ops } = catalogIds;
  const named = (id: string, key: string) => ({
    type: 'entity' as const,
    id,
    key,
    name: key,
    label: key,
    contextRef: context,
  });
  const id = {
    name: 'id',
    label: '编号',
    meaning: '编号',
    valueType: 'id' as const,
    required: true,
  };
  return {
    ...createEmptyDomainModel({ entryContextRefs: [context] }),
    entities: [
      {
        type: 'entity',
        id: context,
        key: 'context.catalog',
        name: 'Catalog',
        label: '目录',
        category: 'context',
        kind: 'domain',
        rootRefs: [publisher],
      },
      {
        ...named(publisher, 'party.publisher'),
        category: 'participant',
        kind: 'party',
        access: [
          ...expandWriteRoles([ops, admin], (id) => id === admin),
          ...(queries.publisher ??
            ([
              {
                operation: 'read',
                scope: 'authorized',
                roleRefs: [admin, ops],
              },
              { operation: 'list', scope: 'public' },
            ] satisfies ParticipantAccess[])),
        ],
        attributes: [
          id,
          {
            name: 'status',
            label: '状态',
            meaning: '出版状态',
            valueType: 'string',
            required: true,
          },
        ],
      },
      {
        ...named(chapter, 'thing.chapter'),
        category: 'participant',
        kind: 'thing',
        access: [
          ...expandWriteRoles([admin], () => true),
          ...(queries.chapter ??
            ([
              { operation: 'read', scope: 'authorized', roleRefs: [admin] },
              { operation: 'list', scope: 'authorized', roleRefs: [admin] },
            ] satisfies ParticipantAccess[])),
        ],
        attributes: [
          id,
          {
            name: 'title',
            label: '名称',
            meaning: '章节名称',
            valueType: 'string',
            required: true,
          },
        ],
      },
      { ...named(admin, 'role.admin'), category: 'role', kind: 'party' },
      { ...named(ops, 'role.ops'), category: 'role', kind: 'party' },
    ],
    relationships: [
      {
        type: 'relationship',
        id: 'has-chapter',
        kind: 'references',
        sourceRef: chapter,
        targetRef: publisher,
        label: '归属',
      },
      {
        type: 'relationship',
        id: 'owns',
        kind: 'plays_role',
        sourceRef: publisher,
        targetRef: admin,
        label: '管理',
      },
    ],
    rules: [
      {
        type: 'rule',
        id: 'editable',
        kind: 'precondition',
        label: '允许编辑',
        description: '已出版后锁定',
        contextRef: context,
        trigger: { event: 'before_write', subjectRef: publisher },
        bindings: {},
        expression: "previous == null || previous.status != 'published'",
        resultType: 'bool',
      },
      {
        type: 'rule',
        id: 'has-content',
        kind: 'invariant',
        label: '至少一章',
        description: '出版需要章节',
        contextRef: context,
        trigger: { event: 'on_write', subjectRef: publisher },
        bindings: { publisher: { ref: publisher } },
        expression:
          "publisher.status != 'published' || size(publisher.chapters) > 0",
        resultType: 'bool',
      },
    ],
    stories: [
      {
        type: 'story',
        id: 'publish',
        title: '出版',
        inputs: {},
        contextRef: context,
        rootEntityRef: publisher,
        scenes: [
          {
            id: 'main',
            title: '出版',
            steps: [
              {
                id: 'new',
                kind: 'operation',
                operation: { action: 'create' },
                activity: 'new',
                objectRef: publisher,
                actorRef: ops,
                values: { status: 'draft' },
              },
              {
                id: 'add',
                kind: 'operation',
                operation: { action: 'create' },
                activity: 'add',
                parentRef: 'new',
                objectRef: chapter,
                actorRef: admin,
                values: { title: 'Intro' },
              },
              {
                id: 'release',
                kind: 'operation',
                operation: { action: 'update', mode: 'partial' },
                activity: 'release',
                targetRef: 'new',
                objectRef: publisher,
                actorRef: admin,
                values: { status: 'published' },
              },
            ],
          },
        ],
      },
    ],
  };
}
