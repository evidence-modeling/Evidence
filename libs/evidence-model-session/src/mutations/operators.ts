import type { RoleifyConfirmationIntent } from '../operators/inputSchemas.js';
import {
  equalJsonData,
  isFulfillmentConfirmation,
  isFulfillmentRequest,
  type EntityCreation,
  type DomainModelDocument,
} from '@evidence/schema';

import {
  allocateEntityIdentities,
  createContractMutator,
  createEntityMutator,
  modelEntityKeys,
  uniqueEntityKey,
} from './entityMutations.js';
import {
  createRelationshipMutator,
  deleteRelationshipMutator,
} from './relationshipMutations.js';
import {
  assertEntityPlacement,
  assertId,
  assertUniqueId,
  fail,
  modelIds,
  requireContractContext,
  requireEntity,
} from './guards.js';

export interface OperatorResult {
  createdIds: readonly string[];
}

type NamedEntity = Pick<EntityCreation, 'key' | 'name' | 'label'>;

const contractContextKeys = (key: string) => ({
  partyA: `${key}.party-a`,
  partyB: `${key}.party-b`,
  agreement: `${key}.agreement`,
});

export function createContractContextOperator(
  document: DomainModelDocument,
  {
    contextKey,
    name,
    label,
    partyA = {
      key: contractContextKeys(contextKey).partyA,
      name: 'Party A',
      label: '甲方',
    },
    partyB = {
      key: contractContextKeys(contextKey).partyB,
      name: 'Party B',
      label: '乙方',
    },
    contractKey = contractContextKeys(contextKey).agreement,
    contractName = name,
    contractLabel = label,
  }: {
    contextKey: string;
    name: string;
    label: string;
    partyA?: NamedEntity;
    partyB?: NamedEntity;
    contractKey?: string;
    contractName?: string;
    contractLabel?: string;
  },
) {
  const [context, roleA, roleB, contract] = allocateEntityIdentities(document, [
    contextKey,
    partyA.key,
    partyB.key,
    contractKey,
  ]);
  const contextId = context!.id;
  const contractId = contract!.id;
  const partyRoleIds = [roleA!.id, roleB!.id] as const;
  createEntityMutator(document, {
    type: 'entity',
    category: 'context',
    kind: 'contract',
    ...context!,
    name,
    label,
  });
  for (const [identity, party] of [
    [roleA!, partyA],
    [roleB!, partyB],
  ] as const)
    createEntityMutator(document, {
      type: 'entity',
      category: 'role',
      kind: 'party',
      contextRef: contextId,
      ...identity,
      name: party.name,
      label: party.label,
    });
  createContractMutator(document, {
    type: 'entity',
    category: 'evidence',
    kind: 'contract',
    ...contract!,
    name: contractName,
    label: contractLabel,
    contextRef: contextId,
    roleRefs: [...partyRoleIds],
    attributes: [
      {
        name: 'signed_at',
        label: '签约时间',
        meaning: '双方签署合约的时间。',
        valueType: 'timestamp',
        required: true,
        keyData: true,
        timeRole: 'occurrence',
      },
    ],
  });
  return {
    contextId,
    contractId,
    partyRoleIds,
    createdIds: [contextId, ...partyRoleIds, contractId],
  };
}

/** Give an unresolved context role a contract while preserving its existing socket bindings. */
export function expandContextRoleOperator(
  document: DomainModelDocument,
  {
    contextRoleId,
    newContextKey: requestedContextKey,
    contractName,
    contractLabel,
  }: {
    contextRoleId: string;
    newContextKey?: string;
    contractName?: string;
    contractLabel?: string;
  },
): OperatorResult & { contextId: string } {
  const role = requireEntity(document, contextRoleId);
  if (role.category !== 'role' || role.kind !== 'context')
    throw new Error('只能从上下文角色创建合约上下文。');
  assertEntityPlacement(document, role);
  if (
    document.relationships.some(
      (edge) => edge.kind === 'plays_role' && edge.targetRef === role.id,
    )
  )
    throw new Error('该上下文角色已绑定合约。');
  const name = (contractName ?? role.name).trim();
  if (!name) throw new Error('请填写合约英文业务名。');
  const label = (contractLabel ?? role.label).trim();
  if (!label) throw new Error('请填写合约名称。');

  const bindingIdFor = (contextKey: string) =>
    `${contextKey}.plays-${role.key}`;
  const allocateContextKey = () => {
    const taken = modelEntityKeys(document);
    const ids = modelIds(document);
    let key = uniqueEntityKey('context', role.key, taken);
    while (
      ids.has(bindingIdFor(key)) ||
      Object.values(contractContextKeys(key)).some((value) => taken.has(value))
    )
      key = uniqueEntityKey('context', role.key, taken);
    return key;
  };
  const contextKey = requestedContextKey ?? allocateContextKey();
  const bindingId = bindingIdFor(contextKey);
  assertId(bindingId);
  assertUniqueId(document, bindingId);
  const { contextId, createdIds } = createContractContextOperator(document, {
    contextKey,
    name,
    label,
  });
  createRelationshipMutator(document, {
    type: 'relationship',
    kind: 'plays_role',
    id: bindingId,
    sourceRef: contextId,
    targetRef: role.id,
    label: `${label}扮演${role.label}`,
  });
  return {
    createdIds: [...createdIds, bindingId],
    contextId,
  };
}

export const roleifyConfirmationMutator = (
  document: DomainModelDocument,
  intent: RoleifyConfirmationIntent,
  before = document,
): OperatorResult => {
  const {
    targetConfirmationRef,
    providerConfirmationRef,
    socket: requested,
  } = intent;
  const target = requireEntity(document, targetConfirmationRef);
  const provider = requireEntity(document, providerConfirmationRef);
  if (
    !isFulfillmentConfirmation(target) ||
    !isFulfillmentConfirmation(provider)
  )
    fail('operator.rejected', '能力角色需要两张真实的履约确认。');
  if (
    target.contextRef === undefined ||
    provider.contextRef === undefined ||
    target.contextRef === provider.contextRef
  )
    fail('operator.rejected', '核心确认和提供方确认必须属于不同的合同上下文。');
  requireContractContext(document, target.contextRef);
  requireContractContext(document, provider.contextRef);

  const isPrimary = (edge: DomainModelDocument['relationships'][number]) =>
    (edge.flowKind ?? 'primary') === 'primary';
  const accepts = (edge: DomainModelDocument['relationships'][number]) =>
    edge.kind === 'references' &&
    edge.sourceRef === target.id &&
    isPrimary(edge);
  const approved = before.relationships.filter(accepts);
  const direct = approved.filter(({ targetRef }) => targetRef === provider.id);
  if (direct.length > 1)
    fail(
      'operator.rejected',
      '同一确认有多条直接引用，不能将它们合并为一个凭证角色。',
    );
  if (
    !direct.length &&
    !(
      requested.mode === 'reuse' &&
      approved.some(({ targetRef }) => targetRef === requested.ref)
    )
  )
    fail(
      'operator.rejected',
      '未找到实际的确认引用或明确接收该凭证的已有角色。',
    );

  for (const confirmation of [target, provider]) {
    if (
      !document.relationships.some((edge) => {
        if (
          edge.kind !== 'references' ||
          edge.sourceRef !== confirmation.id ||
          !isPrimary(edge)
        )
          return false;
        const request = document.entities.find(
          ({ id }) => id === edge.targetRef,
        );
        return (
          isFulfillmentRequest(request) &&
          request.contextRef === confirmation.contextRef
        );
      })
    )
      fail('operator.rejected', '只能接入有实际履约请求的确认凭证。');
  }

  let socket: Exclude<RoleifyConfirmationIntent['socket'], { mode: 'auto' }>;
  if (requested.mode === 'auto') {
    // Do not repurpose a socket solely because the same provider plays it.
    const matching = new Set<string>();
    for (const { targetRef } of approved) {
      const role = document.entities.find(({ id }) => id === targetRef);
      if (
        role?.category === 'role' &&
        role.kind === 'evidence' &&
        role.contextRef === target.contextRef &&
        before.relationships.some(
          (edge) =>
            edge.kind === 'plays_role' &&
            isPrimary(edge) &&
            edge.sourceRef === provider.id &&
            edge.targetRef === role.id,
        )
      )
        matching.add(role.id);
    }
    if (matching.size > 1)
      fail(
        'operator.rejected',
        '有多个已接收这张凭证的位置，请指定实际使用的位置。',
      );
    const ref = matching.values().next().value;
    socket = ref
      ? { mode: 'reuse', ref }
      : {
          mode: 'create',
          key: uniqueEntityKey('role', provider.key, modelEntityKeys(document)),
          name: provider.name,
          label: provider.label,
        };
  } else socket = requested;
  const identity =
    socket.mode === 'create'
      ? allocateEntityIdentities(document, [socket.key])[0]!
      : undefined;
  const socketId = socket.mode === 'reuse' ? socket.ref : identity!.id;
  const createdIds: string[] = [];
  if (socket.mode === 'create') {
    createEntityMutator(document, {
      type: 'entity',
      category: 'role',
      kind: 'evidence',
      ...identity!,
      name: socket.name,
      label: socket.label,
      contextRef: target.contextRef,
    });
    createdIds.push(socketId);
  } else {
    const role = requireEntity(document, socketId);
    if (
      role.category !== 'role' ||
      role.kind !== 'evidence' ||
      role.contextRef !== target.contextRef
    )
      fail('operator.rejected', '只能复用核心合同内的凭证角色。');
    const links = document.relationships.filter(
      ({ targetRef }) => targetRef === socketId,
    );
    const players = links.filter(({ kind }) => kind === 'plays_role');
    const alreadyPlays = players.some(
      ({ sourceRef }) => sourceRef === provider.id,
    );
    if (
      !alreadyPlays &&
      links.some(
        (edge) =>
          edge.kind === 'references' &&
          isPrimary(edge) &&
          edge.sourceRef !== target.id,
      )
    )
      fail(
        'operator.rejected',
        '这个凭证位置也被其他业务使用，不能同时改变它们接收的凭证。',
      );
    if (
      !approved.some(({ targetRef }) => targetRef === socketId) &&
      players.some(
        ({ sourceRef }) =>
          sourceRef !== provider.id &&
          !approved.some(({ targetRef }) => targetRef === sourceRef),
      )
    )
      fail(
        'operator.rejected',
        '该位置已有其他提供方，不能连带接收未认可的凭证。',
      );
  }

  const original = direct[0];
  const termsOf = (edge: DomainModelDocument['relationships'][number]) => {
    const { sourceCardinality, targetCardinality, notes } = edge;
    return {
      ...(sourceCardinality && { sourceCardinality }),
      ...(targetCardinality && { targetCardinality }),
      ...(notes && { notes }),
    };
  };
  const ensureLink = (
    kind: 'references' | 'plays_role',
    sourceRef: string,
    label: string,
  ) => {
    const existing = document.relationships.find(
      (edge) =>
        edge.kind === kind &&
        isPrimary(edge) &&
        edge.sourceRef === sourceRef &&
        edge.targetRef === socketId,
    );
    const directTerms =
      kind === 'references' && original ? original : undefined;
    const inherited = directTerms && termsOf(directTerms);
    if (existing) {
      if (inherited && !equalJsonData(inherited, termsOf(existing)))
        fail('operator.rejected', '已有接收关系与原引用的限制不同，不能合并。');
      return;
    }
    const edge = createRelationshipMutator(document, {
      type: 'relationship',
      id: `relation.${requireEntity(document, sourceRef).key}-${kind === 'references' ? 'uses' : 'plays'}-${requireEntity(document, socketId).key}`,
      kind,
      sourceRef,
      targetRef: socketId,
      label: directTerms?.label ?? label,
      ...inherited,
    });
    createdIds.push(edge.id);
  };
  ensureLink('references', target.id, '确认引用履约能力角色');
  ensureLink('plays_role', provider.id, '外部履约确认扮演能力角色');
  if (original) deleteRelationshipMutator(document, original.id);
  return { createdIds };
};
