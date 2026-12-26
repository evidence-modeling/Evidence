import {
  createDomainGraph,
  type DomainGraph,
  signingContextsOf,
} from '@evidence/model-core';
import {
  isContractContext,
  isPreContractContext,
  isFulfillmentRequest,
  isPartyRole,
  type ContextEntityAST,
  type ContextKind,
  type EntityAST,
  type EvidenceEntityAST,
  type RelationshipAST,
  type RoleEntityAST,
} from '@evidence/schema';

export interface CollapsedProjectionInput {
  readonly graph: DomainGraph;
  readonly collapsedContextIds: ReadonlySet<string>;
  /** Keep a single card per context through changes to the expanded groups. */
  readonly independentSummaries?: boolean;
}

export interface CollapsedContextSummary {
  readonly contextId: string;
  readonly label: string;
  readonly requestCount: number;
  readonly negotiationCount?: number;
  readonly kind?: ContextKind;
  readonly rows?: readonly { label: string; values: readonly string[] }[];
}

export interface CollapsedEdgeOrigins {
  readonly relationshipIds: readonly string[];
  readonly hiddenEntityRefs: readonly string[];
}

export interface CollapsedContextProjection {
  /** Transient input for layout and highlighting. Editing always uses the session graph. */
  readonly graph: DomainGraph;
  /** Only generated nodes, not existing context roles used as representatives. */
  readonly collapsedPlaceholderIds: ReadonlySet<string>;
  readonly placeholders: ReadonlyMap<
    string,
    readonly CollapsedContextSummary[]
  >;
  readonly hiddenOwners: ReadonlyMap<string, string>;
  readonly edgeOrigins: ReadonlyMap<string, CollapsedEdgeOrigins>;
}

const ownerOf = (entity: EntityAST) =>
  entity.category === 'context' ? entity.id : entity.contextRef;

function summaryRows(graph: DomainGraph, context: ContextEntityAST) {
  const rows: { label: string; values: readonly string[] }[] = [];
  const add = (label: string, values: readonly string[]) => {
    if (values.length) rows.push({ label, values: [...new Set(values)] });
  };
  if (context.kind === 'domain') {
    const { roots } = graph.domainHierarchyOf(context);
    add(
      '领域对象',
      roots.map(({ label }) => label),
    );
    return rows;
  }
  const members = graph.entitiesInContext(context.id);
  const agreement = graph.rootContractOf(context.id);
  const signers = agreement?.roleRefs?.map(graph.getEntity).filter(isPartyRole);
  const roles = signers?.length ? signers : members.filter(isPartyRole);
  add(
    '双方',
    roles.flatMap((role) => {
      const parties = graph.partiesOfRole(role.id);
      return parties.length ? parties.map(({ label }) => label) : [role.label];
    }),
  );
  if (context.kind === 'pre_contract') {
    const rounds = graph.negotiationRounds(context.id);
    if (rounds.length)
      rows.push({
        label: '渠道轮次',
        values: rounds.map(({ evidence }) => evidence.label),
      });
    return rows;
  }
  const requests = members.filter(isFulfillmentRequest);
  add(
    '主要履约',
    requests.map(({ label }) => label),
  );
  const pending = requests.flatMap(({ id, label }) => {
    const pair = graph.fulfillmentPair(id);
    const hasConfirmation =
      pair?.confirmations.length ||
      pair?.confirmationRoles.some(
        (role) => graph.confirmationProvidersOf(role.id).length > 0,
      );
    return hasConfirmation ? [] : [label];
  });
  if (!agreement) pending.unshift('签约凭证');
  if (!roles.length) pending.unshift('签约双方');
  add('待核实', pending);
  return rows;
}

function collapsedEdgeLabel(
  graph: DomainGraph,
  originals: readonly RelationshipAST[],
  hidden: ReadonlySet<string>,
) {
  const labels = new Set<string>();
  for (const edge of originals) {
    const evidence = [
      graph.getEntity(edge.sourceRef),
      graph.getEntity(edge.targetRef),
    ].filter(
      (entity): entity is EvidenceEntityAST =>
        entity?.category === 'evidence' && Boolean(entity.label.trim()),
    );
    if (edge.kind === 'signs') {
      if (evidence[0]) labels.add(evidence[0].label);
      continue;
    }
    const hiddenEvidence = evidence.filter(({ id }) => hidden.has(id));
    for (const { label } of hiddenEvidence.length ? hiddenEvidence : evidence)
      labels.add(label);
  }
  if (!labels.size) {
    for (const { id, label } of originals)
      if (label.trim() && label !== id) labels.add(label);
  }
  if (labels.size)
    return [...labels].sort((a, b) => a.localeCompare(b, 'zh')).join(' · ');
  const kind = originals[0]!.kind;
  return kind === 'signs'
    ? '签约创建'
    : kind === 'references'
      ? '引用'
      : '扮演';
}

export function collapseContextProjection({
  graph,
  collapsedContextIds,
  independentSummaries = false,
}: CollapsedProjectionInput): CollapsedContextProjection {
  const collapsedPlaceholderIds = new Set<string>();
  const placeholders = new Map<string, CollapsedContextSummary[]>();
  const hiddenOwners = new Map<string, string>();
  const edgeOrigins = new Map<string, CollapsedEdgeOrigins>();
  const summaries = new Map<
    string,
    { context: ContextEntityAST; summary: CollapsedContextSummary }
  >();
  for (const id of [...collapsedContextIds].sort()) {
    const context = graph.getEntity(id);
    if (context?.category !== 'context') continue;
    const members = graph.entitiesInContext(id);
    summaries.set(id, {
      context,
      summary: {
        contextId: id,
        label: context.label,
        ...(isPreContractContext(context) && {
          negotiationCount: graph.negotiationRounds(id).length,
        }),
        requestCount: members.filter(isFulfillmentRequest).length,
      },
    });
    hiddenOwners.set(id, id);
    for (const member of members) hiddenOwners.set(member.id, id);
  }
  if (!summaries.size)
    return {
      graph,
      collapsedPlaceholderIds,
      placeholders,
      hiddenOwners,
      edgeOrigins,
    };

  const virtualRoles = new Map<string, RoleEntityAST>();
  const represented = new Set<string>();
  const mark = (roleId: string, summary: CollapsedContextSummary) => {
    const contexts = placeholders.get(roleId) ?? [];
    contexts.push(summary);
    placeholders.set(roleId, contexts);
    represented.add(summary.contextId);
  };
  const boundRoles = new Map<string, RoleEntityAST[]>();
  const entry = independentSummaries
    ? undefined
    : graph.document.manifest.entryContextRefs.find(
        (id) => !hiddenOwners.has(id) && isContractContext(graph.getEntity(id)),
      );
  for (const { context, summary } of summaries.values()) {
    if (independentSummaries || context.kind !== 'contract') continue;
    const roles = graph
      .outgoing(summary.contextId)
      .flatMap((edge) => {
        const role = graph.getEntity(edge.targetRef);
        return edge.kind === 'plays_role' &&
          role?.category === 'role' &&
          role.kind === 'context' &&
          !hiddenOwners.has(role.id)
          ? [role]
          : [];
      })
      .sort((a, b) => a.id.localeCompare(b.id));
    boundRoles.set(summary.contextId, roles);
    for (const role of roles) mark(role.id, summary);
  }

  const placeholderFor = (contextId: string, peer?: EntityAST): string => {
    const roles = boundRoles.get(contextId) ?? [];
    const owner = !independentSummaries && peer && ownerOf(peer);
    const ownerContext = owner ? graph.getEntity(owner) : undefined;
    const consumer =
      owner &&
      !hiddenOwners.has(owner) &&
      ownerContext?.category === 'context' &&
      (ownerContext.kind === 'contract' || ownerContext.kind === 'pre_contract')
        ? owner
        : undefined;
    const local = consumer
      ? roles.filter((role) => role.contextRef === consumer)
      : roles;
    // A contract may play several roles in the same consumer. Prefer the one already linked to this socket or evidence.
    const linked =
      peer && local.find((role) => graph.relatedIds(role.id).includes(peer.id));
    const existing = linked ?? local[0];
    if (existing) return existing.id;

    // The overview gives a shared context one card across all of its consumers.
    const { context, summary } = summaries.get(contextId)!;
    const host = isContractContext(context) ? (consumer ?? entry) : undefined;
    const id = `__collapsed_ctx:${host ?? ''}:${contextId}`;
    if (!virtualRoles.has(id)) {
      virtualRoles.set(id, {
        type: 'entity',
        category: 'role',
        kind: 'context',
        id,
        key: context.key,
        name: context.name,
        label: summary.label,
        contextRef: host ?? contextId,
      });
      collapsedPlaceholderIds.add(id);
      mark(
        id,
        host
          ? summary
          : {
              ...summary,
              kind: context.kind,
              rows: summaryRows(graph, context),
            },
      );
    }
    return id;
  };

  type EdgeGroup = {
    sourceRef: string;
    targetRef: string;
    originals: RelationshipAST[];
    hidden: Set<string>;
  };
  const groups = new Map<string, EdgeGroup>();
  for (const edge of graph.relationships()) {
    const sourceOwner = hiddenOwners.get(edge.sourceRef);
    const targetOwner = hiddenOwners.get(edge.targetRef);
    if (sourceOwner && sourceOwner === targetOwner) continue;
    const source = graph.getEntity(edge.sourceRef);
    const target = graph.getEntity(edge.targetRef);
    if (!source || !target) continue;
    const sourceRef = sourceOwner
      ? placeholderFor(sourceOwner, target)
      : source.id;
    const targetRef = targetOwner
      ? placeholderFor(
          targetOwner,
          signingContextsOf(edge, graph.getEntity) ? undefined : source,
        )
      : target.id;
    if (sourceRef === targetRef) continue;
    const key = [
      edge.kind,
      edge.flowKind ?? 'primary',
      edge.terminalRemedyKind ?? '',
      sourceRef,
      targetRef,
    ].join('|');
    const group = groups.get(key) ?? {
      sourceRef,
      targetRef,
      originals: [],
      hidden: new Set<string>(),
    };
    group.originals.push(edge);
    if (sourceOwner) group.hidden.add(source.id);
    if (targetOwner) group.hidden.add(target.id);
    groups.set(key, group);
  }
  for (const id of summaries.keys())
    if (!represented.has(id)) placeholderFor(id);

  const relationships: RelationshipAST[] = [];
  for (const [key, group] of groups) {
    if (!group.hidden.size) {
      relationships.push(...group.originals);
      continue;
    }
    const id = `__collapsed_edge:${key}`;
    const first = group.originals[0]!;
    relationships.push({
      type: 'relationship',
      id,
      kind: first.kind,
      flowKind: first.flowKind ?? 'primary',
      terminalRemedyKind: first.terminalRemedyKind,
      sourceRef: group.sourceRef,
      targetRef: group.targetRef,
      label: collapsedEdgeLabel(graph, group.originals, group.hidden),
    });
    edgeOrigins.set(id, {
      relationshipIds: group.originals.map((edge) => edge.id).sort(),
      hiddenEntityRefs: [...group.hidden].sort(),
    });
  }
  const projected = createDomainGraph({
    ...graph.document,
    entities: [
      ...graph.entities().filter((entity) => !hiddenOwners.has(entity.id)),
      ...virtualRoles.values(),
    ],
    relationships,
    rules: graph
      .rules()
      .filter((rule) => !hiddenOwners.has(rule.contextRef ?? '')),
  });
  return {
    graph: projected,
    collapsedPlaceholderIds,
    placeholders,
    hiddenOwners,
    edgeOrigins,
  };
}
