import type {
  FulfillmentChainSchema,
  SettlementClockSchema,
  BreachOutcomeDraftSchema,
  keyDataSources,
} from '@evidence/model-core/host-inputs';
import type { z } from 'zod';
import {
  EVIDENCE_TIME_ATTRIBUTES,
  TERMINAL_REMEDY_LABELS,
  isFulfillmentRequest,
  timeAttributeOf,
  type DomainModelDocument,
} from '@evidence/schema';
import { upsertEntities } from './batchEntities.js';
import { upsertRelationships } from './batchRelationships.js';
import {
  mutateRules,
  resolveRuleBindings,
  resolveRuleTrigger,
} from './batchRules.js';
import {
  attachRootContract,
  addRequestWithProofRole,
  recordBreachOutcomeMutator,
} from './evidenceGrowth.js';
import {
  oppositeContractRole,
  writeFulfillmentPair,
} from './fulfillmentPairMutations.js';
import { fail, requireContractContext } from './guards.js';
import {
  entityIdOf,
  findEntityByRef,
  resolveEntityInDraft,
} from './resolveRef.js';
import {
  type GrowthEdge,
  applySources,
  evidenceAttributes,
  referenceEdges,
} from './growthDrafts.js';

type SourceUpdate = {
  ref: string;
  keyDataSources: z.output<typeof keyDataSources>;
};
export function addSettlementClock(
  draft: DomainModelDocument,
  pair: z.output<typeof SettlementClockSchema>,
) {
  const request = resolveEntityInDraft(
    draft,
    pair.requestRef,
    'fulfillment_request',
  );
  const receipt = resolveEntityInDraft(
    draft,
    pair.confirmationRef,
    'fulfillment_confirmation',
  );
  if (
    request.category !== 'evidence' ||
    receipt.category !== 'evidence' ||
    !request.contextRef ||
    request.contextRef !== receipt.contextRef
  )
    fail('context.responsibility', '结清凭证须属于同一合同。');
  const contextRef = request.contextRef;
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
    !pair.completionRuleId ||
    !draft.rules.some(
      (rule) =>
        rule.id === pair.completionRuleId &&
        rule.kind === 'completion' &&
        rule.trigger.requestRef === request.id &&
        rule.trigger.subjectRef === receipt.id,
    ) ||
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

export function applyFulfillmentChain(
  draft: DomainModelDocument,
  input: z.output<typeof FulfillmentChainSchema>,
) {
  const { evidences, fulfillmentPairs, breachOutcomes } = input;
  const contextRef = entityIdOf(draft, input.contractContextRef);
  requireContractContext(draft, contextRef);
  const createdIds: string[] = [];
  for (const evidence of evidences) {
    const entity = resolveEntityInDraft(draft, evidence.key);
    if (entity.category !== 'evidence' || entity.contextRef !== contextRef)
      fail('context.responsibility', '履约凭证必须属于指定合同。');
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
