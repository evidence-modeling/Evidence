import type { z } from 'zod';
import {
  EVIDENCE_TIME_ATTRIBUTES,
  TERMINAL_REMEDY_LABELS,
  isFulfillmentRequest,
  timeAttributeOf,
  type DomainModelDocument,
} from '@evidence/schema';
import {
  isChannelEvidence,
  assertValidDomainModel,
} from '@evidence/model-core';
import { upsertEntities } from './batchEntities.js';
import { upsertRelationships } from './batchRelationships.js';
import {
  mutateRules,
  resolveRuleBindings,
  resolveRuleTrigger,
} from './batchRules.js';
import {
  assignFulfillmentContextMutator,
  attachRootContract,
  addRequestWithProofRole,
  recordBreachOutcomeMutator,
} from './evidenceGrowth.js';
import {
  oppositeContractRole,
  writeFulfillmentPair,
} from './fulfillmentPairMutations.js';
import { fail, requireContractContext } from './guards.js';
import { updateModelManifest } from './manifest.js';
import {
  entityIdOf,
  findEntityByRef,
  resolveEntityInDraft,
} from './resolveRef.js';
import {
  type GrowthEdge,
  applySources,
  evidenceAttributes,
  participantEntity,
  participantEdges,
  referenceEdges,
  writeRoles,
} from './growthDrafts.js';
import type {
  BreachOutcomeDraftSchema,
  FulfillmentPairDraftSchema,
  GrowContractInputSchema,
  GrowDomainInputSchema,
  GrowFulfillmentInputSchema,
  UpsertEntityItemSchema,
  keyDataSources,
} from '@evidence/model-core/host-inputs';

type EntityItem = z.output<typeof UpsertEntityItemSchema>;
type SourceUpdate = {
  ref: string;
  keyDataSources: z.output<typeof keyDataSources>;
};
const one = { min: 1, max: 1 } as const;

export function growDomain(
  draft: DomainModelDocument,
  input: z.output<typeof GrowDomainInputSchema>,
) {
  const { context, roles, participants, rules, manifest } = input;
  const createdIds = [
    ...upsertEntities(draft, {
      entities: [
        {
          ...context,
          category: 'context',
          kind: 'domain',
          rootRefs: context.rootRefs ?? [participants[0]!.key],
        },
        ...participants.map((participant) =>
          participantEntity(context.key, participant),
        ),
      ],
    }).createdIds,
  ];
  createdIds.push(...writeRoles(draft, context.key, roles));
  createdIds.push(
    ...upsertRelationships(draft, {
      relationships: participantEdges(participants),
    }).createdIds,
  );
  createdIds.push(
    ...mutateRules(draft, {
      upsert: rules.map((rule) => {
        if (
          rule.contextRef &&
          entityIdOf(draft, rule.contextRef) !== entityIdOf(draft, context.key)
        )
          fail(
            'rule.context',
            `规则 ${rule.id} 必须属于新建领域 ${context.key}。`,
          );
        return { rule: { ...rule, contextRef: context.key } };
      }),
    }).createdIds,
  );
  if (manifest) updateModelManifest(draft, manifest);
  assertValidDomainModel(draft);
  return { createdIds };
}

export function growContract(
  draft: DomainModelDocument,
  input: z.output<typeof GrowContractInputSchema>,
) {
  const { manifest, domainParticipants, preContract, contracts } = input;
  const createdIds: string[] = [];
  const addEntities = (entities: EntityItem[]) =>
    createdIds.push(...upsertEntities(draft, { entities }).createdIds);
  const edges = participantEdges(domainParticipants);
  const subjectDrafts = contracts.flatMap(({ subjectMatter }) =>
    subjectMatter?.mode === 'create'
      ? [{ ...subjectMatter, kind: 'thing' as const }]
      : [],
  );
  const participants = [...domainParticipants, ...subjectDrafts];
  const implicitDomainKey = `${contracts[0]!.key}.domain`;
  const implicitMembers = participants.filter(({ contextRef }) => !contextRef);
  if (implicitMembers.length)
    addEntities([
      {
        key: implicitDomainKey,
        label: `${contracts[0]!.label}的基础资料`,
        category: 'context',
        kind: 'domain',
        rootRefs: implicitMembers
          .filter(
            (member) => !('tracesTo' in member) || !member.tracesTo.length,
          )
          .map(({ key }) => key),
      },
      ...implicitMembers.map((participant) =>
        participantEntity(implicitDomainKey, participant),
      ),
    ]);
  addEntities(
    participants
      .filter(({ contextRef }) => contextRef)
      .map((participant) =>
        participantEntity(participant.contextRef!, participant),
      ),
  );
  const subjects = new Set<string>();
  for (const contract of contracts) {
    const {
      key,
      name,
      label,
      roles,
      subjectMatter,
      contractEvidence,
      signedFromProposalRef,
      signingLabel,
    } = contract;
    addEntities([{ key, name, label, category: 'context', kind: 'contract' }]);
    createdIds.push(...writeRoles(draft, key, roles));
    addEntities([
      {
        key: contractEvidence.key,
        name: contractEvidence.name,
        label: contractEvidence.label,
        category: 'evidence',
        kind: 'contract',
        contextRef: key,
        roleRefs: roles.map(({ key }) => key),
        attributes: {
          upsert: evidenceAttributes(
            'contract',
            contractEvidence.attributes,
            undefined,
            true,
          ),
        },
      },
      { ref: key, rootRefs: [contractEvidence.key] },
    ]);
    const subject =
      subjectMatter?.mode === 'create' ? subjectMatter.key : subjectMatter?.ref;
    if (subject) {
      const thing = resolveEntityInDraft(draft, subject, 'thing');
      subjects.add(thing.id);
      edges.push({
        kind: 'references',
        sourceRef: contractEvidence.key,
        targetRef: thing.id,
        targetCardinality: one,
        label: '合同标的',
      });
    }
    if (signedFromProposalRef)
      edges.push({
        kind: 'signs',
        sourceRef: signedFromProposalRef,
        targetRef: contractEvidence.key,
        label: signingLabel,
      });
    edges.push(
      ...referenceEdges(contractEvidence.key, contractEvidence.tracesTo),
    );
  }
  if (preContract) {
    addEntities([
      {
        key: preContract.key,
        name: preContract.name,
        label: preContract.label,
        category: 'context',
        kind: 'pre_contract',
      },
    ]);
    createdIds.push(...writeRoles(draft, preContract.key, preContract.roles));
    if (!subjects.size)
      for (const participant of participants.filter(
        ({ kind }) => kind === 'thing',
      ))
        subjects.add(entityIdOf(draft, participant.key));
    const entries: EntityItem[] = [];
    const channelKeys = new Set(
      preContract.evidences
        .filter(({ kind }) => kind !== 'other_evidence')
        .map(({ key }) => key),
    );
    for (const evidence of preContract.evidences) {
      const {
        key,
        name,
        label,
        kind,
        responsibleRoleRef,
        entryPlacement,
        subjectMatter,
      } = evidence;
      const isChannel = kind !== 'other_evidence';
      const followsChannelRound =
        isChannel &&
        evidence.tracesTo.some(
          ({ targetRef }) =>
            channelKeys.has(targetRef) ||
            isChannelEvidence(findEntityByRef(draft, targetRef)),
        );
      const subjectRef =
        evidence.subjectRef ??
        (isChannel &&
        !followsChannelRound &&
        !subjectMatter &&
        subjects.size === 1
          ? [...subjects][0]
          : undefined);
      const serviceEntry =
        isChannel &&
        !followsChannelRound &&
        !subjectRef &&
        (subjectMatter === 'service' || subjects.size === 0);
      entries.push({
        key,
        name,
        label,
        category: 'evidence',
        kind,
        contextRef: preContract.key,
        stage: evidence.stage ?? (isChannel ? kind : undefined),
        responsibleRoleRef,
        entryPlacement:
          entryPlacement ?? (serviceEntry ? 'top_level' : undefined),
        subjectMatter: subjectMatter ?? (serviceEntry ? 'service' : undefined),
        attributes: { upsert: evidenceAttributes(kind, evidence.attributes) },
      });
      if (subjectRef)
        edges.push({
          kind: 'references',
          sourceRef: key,
          targetRef: subjectRef,
          label: '渠道标的',
          targetCardinality: evidence.subjectCardinality ?? one,
        });
      edges.push(...referenceEdges(key, evidence.tracesTo));
    }
    addEntities(entries);
  }
  createdIds.push(
    ...upsertRelationships(draft, { relationships: edges }).createdIds,
  );
  const allEvidence = [
    ...contracts.map(({ contractEvidence }) => contractEvidence),
    ...(preContract?.evidences ?? []),
  ];
  for (const evidence of allEvidence)
    createdIds.push(
      ...applySources(draft, evidence.key, evidence.keyDataSources),
    );
  if (manifest) updateModelManifest(draft, manifest);
  assertValidDomainModel(draft);
  return { createdIds };
}

function addSettlementClock(
  draft: DomainModelDocument,
  contextRef: string,
  pair: Extract<
    z.output<typeof FulfillmentPairDraftSchema>,
    { settlementClock?: string }
  > & { settlementClock: string },
) {
  const request = resolveEntityInDraft(
    draft,
    'requestRef' in pair ? pair.requestRef : pair.request.key,
  );
  const receipt = resolveEntityInDraft(
    draft,
    'confirmationRef' in pair ? pair.confirmationRef : pair.result.key,
  );
  const clock = pair.settlementClock;
  const field = receipt.attributes?.find((a) => a.name === clock);
  const deadline = timeAttributeOf(request, 'deadline');
  const start = timeAttributeOf(request, 'start');
  if (
    !deadline ||
    !start ||
    field?.valueType !== 'timestamp' ||
    !field.required ||
    field.derivedByRuleRef
  )
    fail(
      'attribute.time.missing',
      '结清需要申请的开始和截止时间，以及确认上的必填实收时间字段。',
    );
  if (
    !('completionRule' in pair && pair.completionRule) ||
    draft.rules.some(
      (r) =>
        r.trigger?.event === 'on_deadline' &&
        r.trigger.subjectRef === request.id,
    )
  )
    fail(
      'operator.rejected',
      '持续计日需要显式的核销完成规则，且本金申请不能在截止时关闭。',
    );
  if (receipt.attributes?.some((a) => a.name === 'overdue_days'))
    fail(
      'derivation.alreadyBound',
      '结清确认已有 overdue_days，不能覆盖原有定义。',
    );
  const bindings = {
    bills: { ref: request.id, cardinality: 'many' as const },
    paid: { ref: receipt.id },
  };
  const due = 'bills.map(b, b.' + deadline.name + ')[0]';
  const at = 'paid.' + clock;
  const common = { type: 'rule' as const, contextRef };
  const fieldName = 'overdue_days';
  const ids = upsertEntities(draft, {
    entities: [
      {
        ref: receipt.id,
        attributes: {
          upsert: [
            {
              name: fieldName,
              label: '逾期整天数',
              meaning: '同一截止时刻至本次实收的完整天数，零头和费率另议。',
              valueType: 'int',
              keyData: true,
              required: true,
            },
          ],
        },
      },
    ],
  }).createdIds;
  const rules = mutateRules(draft, {
    upsert: [
      {
        rule: {
          ...common,
          id: 'rule.' + receipt.key + '-settlement-clock',
          kind: 'precondition',
          label: '校验结清时间和账期',
          description: '同次结清须同一截止时间，实收不得早于申请或晚于确认。',
          bindings: { ...bindings, now: { type: 'timestamp' } },
          trigger: { event: 'before_emit', subjectRef: receipt.id },
          resultType: 'bool',
          expression:
            'bills.size() > 0 && ' +
            at +
            ' <= now && bills.all(b, b.' +
            deadline.name +
            ' == ' +
            due +
            ' && ' +
            at +
            ' >= b.' +
            start.name +
            ')',
        },
      },
      {
        rule: {
          ...common,
          id: 'rule.' + receipt.key + '-overdue-days',
          kind: 'derivation',
          label: '结清时核算逾期天数',
          description: '按实收时刻冻结逾期整日数，不推定费用。',
          bindings,
          target: { entityRef: receipt.id, attribute: fieldName },
          resultType: 'int',
          expression:
            at +
            ' <= ' +
            due +
            ' ? 0 : (' +
            at +
            ' - ' +
            due +
            ').getMilliseconds() / 86400000',
        },
      },
    ],
  });
  return [...ids, ...rules.createdIds];
}

export function growFulfillment(
  draft: DomainModelDocument,
  input: z.output<typeof GrowFulfillmentInputSchema>,
) {
  const {
    evidences,
    fulfillmentPairs,
    breachOutcomes,
    rules,
    assignRequestRefs,
  } = input;
  const contextRef = entityIdOf(draft, input.contractContextRef);
  requireContractContext(draft, contextRef);
  const createdIds: string[] = [];
  for (const ref of assignRequestRefs ?? [])
    assignFulfillmentContextMutator(draft, {
      requestRef: entityIdOf(draft, ref),
      contextRef,
    });
  createdIds.push(
    ...upsertEntities(draft, {
      entities: evidences.map(
        ({
          key,
          name,
          label,
          kind,
          responsibleRoleRef,
          callbackRoleRefs,
          asyncAcceptance,
          fulfillmentAction,
          attributes,
          deadlineMeaning,
        }) => ({
          key,
          name,
          label,
          kind,
          category: 'evidence',
          stage: 'fulfillment',
          contextRef,
          responsibleRoleRef,
          callbackRoleRefs,
          asyncAcceptance,
          fulfillmentAction,
          attributes: {
            upsert: evidenceAttributes(kind, attributes, deadlineMeaning),
          },
        }),
      ),
    }).createdIds,
  );
  for (const evidence of evidences) {
    const entity = resolveEntityInDraft(draft, evidence.key);
    if (isFulfillmentRequest(entity)) attachRootContract(draft, entity);
  }
  // Each rule must see its confirmation chain. Embedded pairs and remedies
  // can introduce targets later in this same transaction.
  let edges = evidences.flatMap(({ key, tracesTo }) =>
    referenceEdges(key, tracesTo),
  );
  function linkAvailableReferences() {
    const ready: GrowthEdge[] = [];
    const deferred: typeof edges = [];
    for (const edge of edges) {
      if (findEntityByRef(draft, edge.targetRef)) ready.push(edge);
      else deferred.push(edge);
    }
    createdIds.push(
      ...upsertRelationships(draft, { relationships: ready }).createdIds,
    );
    edges = deferred;
  }
  linkAvailableReferences();
  const sourceUpdates: SourceUpdate[] = evidences.map(
    ({ key, keyDataSources }) => ({ ref: key, keyDataSources }),
  );
  for (const item of fulfillmentPairs) {
    if ('requestRef' in item) {
      createdIds.push(...writeFulfillmentPair(draft, { contextRef, ...item }));
      continue;
    }
    const { request, result } = item;
    const { attributes, keyDataSources, tracesTo, ...requestFields } = request;
    const confirmationRole =
      result.kind === 'confirmation'
        ? entityIdOf(draft, result.responsibleRoleRef)
        : undefined;
    const normalizedRequest = {
      ...requestFields,
      name: request.name ?? request.key,
      responsibleRoleRef:
        request.responsibleRoleRef !== undefined
          ? entityIdOf(draft, request.responsibleRoleRef)
          : confirmationRole &&
            oppositeContractRole(
              draft,
              contextRef,
              confirmationRole,
              result.kind === 'confirmation' ? result.key : undefined,
            ),
    };
    let confirmationKey: string | undefined;
    if (result.kind === 'proof_role') {
      createdIds.push(
        ...addRequestWithProofRole(
          draft,
          contextRef,
          normalizedRequest,
          entityIdOf(draft, result.roleRef),
        ).createdIds,
      );
    } else {
      confirmationKey = result.key;
      createdIds.push(
        ...upsertEntities(draft, {
          entities: [
            {
              ...normalizedRequest,
              category: 'evidence',
              kind: 'fulfillment_request',
              stage: 'fulfillment',
              contextRef,
              attributes: {
                upsert: evidenceAttributes(
                  'fulfillment_request',
                  attributes,
                  request.deadlineMeaning,
                ),
              },
            },
            {
              key: result.key,
              name: result.name,
              label: result.label,
              category: 'evidence',
              kind: 'fulfillment_confirmation',
              stage: 'fulfillment',
              contextRef,
              responsibleRoleRef: confirmationRole,
              callbackRoleRefs: result.callbackRoleRefs,
              asyncAcceptance: result.asyncAcceptance,
              attributes: {
                upsert: evidenceAttributes('fulfillment_confirmation', [
                  ...(result.occurrence
                    ? [
                        {
                          ...result.occurrence,
                          name: EVIDENCE_TIME_ATTRIBUTES
                            .fulfillment_confirmation.occurrence,
                          valueType: 'timestamp' as const,
                          required: true,
                          keyData: true,
                          timeRole: 'occurrence' as const,
                          source: { kind: 'fact' as const },
                        },
                      ]
                    : []),
                  ...(result.keyData ?? []).map((field) => ({
                    ...field,
                    keyData: true,
                  })),
                  ...(result.attributes ?? []),
                ]),
              },
            },
          ],
        }).createdIds,
      );
      const obligation = resolveEntityInDraft(draft, request.key);
      if (isFulfillmentRequest(obligation))
        attachRootContract(draft, obligation);
      createdIds.push(
        ...writeFulfillmentPair(draft, {
          contextRef,
          requestRef: request.key,
          confirmationRef: result.key,
          singleton: true,
          completionRule:
            'completionRule' in item ? item.completionRule : undefined,
        }),
      );
    }
    if (attributes?.length && !confirmationKey)
      createdIds.push(
        ...upsertEntities(draft, {
          entities: [{ ref: request.key, attributes: { upsert: attributes } }],
        }).createdIds,
      );
    edges.push(...referenceEdges(request.key, tracesTo));
    sourceUpdates.push({ ref: request.key, keyDataSources });
    if (result.kind === 'confirmation') {
      edges.push(...referenceEdges(result.key, result.tracesTo));
      sourceUpdates.push({
        ref: result.key,
        keyDataSources: result.keyDataSources,
      });
    }
  }
  for (const breach of breachOutcomes) {
    linkAvailableReferences();
    createdIds.push(
      ...growBreach(draft, contextRef, breach, edges, sourceUpdates),
    );
  }
  createdIds.push(
    ...upsertRelationships(draft, { relationships: edges }).createdIds,
  );
  for (const evidence of sourceUpdates)
    createdIds.push(
      ...applySources(draft, evidence.ref, evidence.keyDataSources),
    );
  if (rules.length)
    createdIds.push(
      ...mutateRules(draft, {
        upsert: rules.map((rule) => {
          if (
            rule.contextRef &&
            entityIdOf(draft, rule.contextRef) !== contextRef
          )
            fail(
              'rule.context',
              `规则 ${rule.id} 必须属于合同上下文 ${input.contractContextRef}。`,
            );
          return { rule: { ...rule, contextRef } };
        }),
      }).createdIds,
    );
  for (const pair of fulfillmentPairs) {
    if ('settlementClock' in pair && pair.settlementClock)
      createdIds.push(
        ...addSettlementClock(draft, contextRef, {
          ...pair,
          settlementClock: pair.settlementClock,
        }),
      );
  }
  assertValidDomainModel(draft);
  return { createdIds };
}

function growBreach(
  draft: DomainModelDocument,
  contextRef: string,
  input: z.output<typeof BreachOutcomeDraftSchema>,
  edges: ReturnType<typeof referenceEdges>,
  sourceUpdates: SourceUpdate[],
) {
  const { condition, breachRule, outcome, forkSource } = input;
  const request = resolveEntityInDraft(draft, input.requestRef);
  if (!isFulfillmentRequest(request) || request.contextRef !== contextRef)
    fail(
      'context.responsibility',
      `违约请求 ${input.requestRef} 必须属于合同 ${contextRef}。`,
    );
  const roleId = (ref: string | undefined) => ref && entityIdOf(draft, ref);
  const rule = breachRule && {
    ...breachRule,
    bindings: resolveRuleBindings(draft, breachRule.bindings),
    trigger: resolveRuleTrigger(draft, breachRule.trigger),
  };
  const common = {
    requestRef: request.id,
    condition: condition ?? breachRule!.description,
    breachRule: rule,
    forkSource,
  };
  if (outcome.kind === 'terminal') {
    if (outcome.terminalRemedyKind === 'auto_expire') {
      if (outcome.handoff)
        fail('relationship.shape', '自动失效由系统记录，请移除 handoff。');
      return recordBreachOutcomeMutator(draft, {
        ...common,
        outcome: {
          kind: 'automatic_expiry',
          label: outcome.label ?? TERMINAL_REMEDY_LABELS.auto_expire,
        },
      }).createdIds;
    }
    const handoff = outcome.handoff ?? {
      name: outcome.terminalRemedyKind,
      label:
        outcome.label ?? TERMINAL_REMEDY_LABELS[outcome.terminalRemedyKind],
    };
    return recordBreachOutcomeMutator(draft, {
      ...common,
      outcome: {
        kind: 'terminal_escalation',
        remedyKind: outcome.terminalRemedyKind,
        handoff: {
          ...handoff,
          responsibleRoleRef: roleId(handoff.responsibleRoleRef),
        },
      },
    }).createdIds;
  }
  const { remedyRequest, remedyConfirmation, completionRule } = outcome;
  const { attributes, keyDataSources, tracesTo, ...remedy } = remedyRequest;
  const {
    attributes: confirmationAttributes,
    keyDataSources: confirmationSources,
    callbackRoleRefs,
    tracesTo: confirmationTraces,
    ...confirmation
  } = remedyConfirmation;
  const result = recordBreachOutcomeMutator(
    draft,
    {
      ...common,
      outcome: {
        kind: 'compensation_pair',
        request: {
          ...remedy,
          name: remedy.name ?? remedy.key ?? remedy.label,
          responsibleRoleRef: roleId(remedy.responsibleRoleRef),
        },
        confirmation: {
          ...confirmation,
          label: remedyConfirmation.label,
          name:
            remedyConfirmation.name ??
            remedyConfirmation.key ??
            remedyConfirmation.label,
          responsibleRoleRef: roleId(remedyConfirmation.responsibleRoleRef),
        },
      },
    },
    { completion: completionRule === undefined },
  );
  const createdIds = [...result.createdIds];
  if (attributes?.length)
    createdIds.push(
      ...upsertEntities(draft, {
        entities: [
          { ref: result.outcomeRef, attributes: { upsert: attributes } },
        ],
      }).createdIds,
    );
  edges.push(...referenceEdges(result.outcomeRef, tracesTo));
  sourceUpdates.push({ ref: result.outcomeRef, keyDataSources });
  if (confirmationAttributes?.length || callbackRoleRefs?.length)
    createdIds.push(
      ...upsertEntities(draft, {
        entities: [
          {
            ref: result.confirmationRef,
            callbackRoleRefs,
            ...(confirmationAttributes && {
              attributes: { upsert: confirmationAttributes },
            }),
          },
        ],
      }).createdIds,
    );
  edges.push(...referenceEdges(result.confirmationRef, confirmationTraces));
  sourceUpdates.push({
    ref: result.confirmationRef,
    keyDataSources: confirmationSources,
  });
  if (completionRule)
    createdIds.push(
      ...writeFulfillmentPair(draft, {
        contextRef,
        requestRef: result.outcomeRef,
        confirmationRef: result.confirmationRef,
        completionRule,
      }),
    );
  return createdIds;
}
