import type { z } from 'zod';
import type { DomainModelDocument } from '@evidence/schema';
import { isChannelEvidence } from '@evidence/model-core';
import type {
  GrowDomainInputSchema,
  GrowContractInputSchema,
  GrowFulfillmentInputSchema,
  UpsertEntityItemSchema,
} from '@evidence/model-core/host-inputs';
import {
  entityIdOf,
  findEntityByRef,
  resolveEntityInDraft,
} from '../mutations/resolveRef.js';
import { fail, requireContractContext } from '../mutations/guards.js';
import {
  participantEdges,
  participantEntity,
  referenceEdges,
  evidenceAttributes,
  roleBatch,
} from '../mutations/growthDrafts.js';
import type { OperatorPlan } from './plan.js';

type EntityItem = z.output<typeof UpsertEntityItemSchema>;
const one = { min: 1, max: 1 } as const;

export function planDomain(
  plan: OperatorPlan,
  input: z.output<typeof GrowDomainInputSchema>,
) {
  const { context, roles, participants, rules, manifest } = input;
  plan.entities([
    {
      ...context,
      category: 'context',
      kind: 'domain',
      rootRefs: context.rootRefs ?? [participants[0].key],
    },
    ...participants.map((participant) =>
      participantEntity(context.key, participant),
    ),
  ]);
  const batch = roleBatch(context.key, roles);
  plan.entities(batch.entities);
  plan.relationships(batch.relationships);
  plan.relationships(participantEdges(participants));
  for (const rule of rules) {
    if (rule.contextRef && rule.contextRef !== context.key)
      fail('rule.context', `规则 ${rule.id} 必须属于新建领域 ${context.key}。`);
    plan.add(
      { op: 'merge_rule', rule: { ...rule, contextRef: context.key } },
      'rules',
    );
  }
  if (manifest)
    plan.add({ op: 'update_model_manifest', ...manifest }, 'manifest');
}

export function planContract(
  plan: OperatorPlan,
  input: z.output<typeof GrowContractInputSchema>,
  model: Readonly<DomainModelDocument>,
) {
  const { manifest, domainParticipants, preContract, contracts } = input;
  const addRoles = (
    contextRef: string,
    roles: Parameters<typeof roleBatch>[1],
  ) => {
    const batch = roleBatch(contextRef, roles);
    plan.entities(batch.entities);
    plan.relationships(batch.relationships);
  };
  const edges = participantEdges(domainParticipants);
  const subjectDrafts = contracts.flatMap(({ subjectMatter }) =>
    subjectMatter?.mode === 'create'
      ? [{ ...subjectMatter, kind: 'thing' as const }]
      : [],
  );
  const participants = [...domainParticipants, ...subjectDrafts];
  const implicitDomainKey = `${contracts[0].key}.domain`;
  const implicitMembers = participants.filter(({ contextRef }) => !contextRef);
  if (implicitMembers.length)
    plan.entities([
      {
        key: implicitDomainKey,
        label: `${contracts[0].label}的基础资料`,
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
  plan.entities(
    participants.flatMap((participant) =>
      participant.contextRef
        ? [participantEntity(participant.contextRef, participant)]
        : [],
    ),
  );
  const subjects = new Set<string>();
  const newThings = new Set(
    participants.filter((p) => p.kind === 'thing').map((p) => p.key),
  );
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
    plan.entities([
      { key, name, label, category: 'context', kind: 'contract' },
    ]);
    addRoles(key, roles);
    plan.entities([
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
      const ref = newThings.has(subject)
        ? subject
        : resolveEntityInDraft(model, subject, 'thing').id;
      subjects.add(ref);
      edges.push({
        kind: 'references',
        sourceRef: contractEvidence.key,
        targetRef: ref,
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
    plan.entities([
      {
        key: preContract.key,
        name: preContract.name,
        label: preContract.label,
        category: 'context',
        kind: 'pre_contract',
      },
    ]);
    addRoles(preContract.key, preContract.roles);
    if (!subjects.size)
      for (const participant of participants.filter(
        ({ kind }) => kind === 'thing',
      ))
        subjects.add(participant.key);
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
            isChannelEvidence(findEntityByRef(model, targetRef)),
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
    plan.entities(entries);
  }
  plan.relationships(edges);
  for (const evidence of [
    ...contracts.map((c) => c.contractEvidence),
    ...(preContract?.evidences ?? []),
  ]) {
    for (const [attribute, decision] of Object.entries(
      evidence.keyDataSources ?? {},
    ))
      plan.add(
        { op: 'bind_field_source', ref: evidence.key, attribute, decision },
        'keyDataSources',
      );
  }
  if (manifest)
    plan.add({ op: 'update_model_manifest', ...manifest }, 'manifest');
}

export function contractResult(
  input: z.output<typeof GrowContractInputSchema>,
  createdIds: readonly string[],
) {
  return {
    createdIds,
    fulfillmentRefs: input.contracts.map(
      ({ key, contractEvidence, roles }) => ({
        contractContextRef: key,
        contractEvidenceRef: contractEvidence.key,
        partyRoleRefs: roles.map((role) => role.key),
      }),
    ),
  };
}

export function planFulfillment(
  plan: OperatorPlan,
  input: z.output<typeof GrowFulfillmentInputSchema>,
  model: Readonly<DomainModelDocument>,
) {
  const {
    evidences,
    fulfillmentPairs,
    breachOutcomes,
    rules,
    assignRequestRefs,
  } = input;
  const contextRef = entityIdOf(model, input.contractContextRef);
  requireContractContext(model, contextRef);
  assignRequestRefs?.forEach((requestRef, i) =>
    plan.add(
      { op: 'assign_fulfillment_context', requestRef, contextRef },
      `assignRequestRefs.${i}`,
    ),
  );
  plan.entities(
    evidences.map(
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
  );
  if (evidences.length || fulfillmentPairs.length || breachOutcomes.length) {
    let chainPairs = fulfillmentPairs;
    for (const [i, pair] of fulfillmentPairs.entries()) {
      if (!('settlementClock' in pair)) continue;
      const { settlementClock: _settlementClock, ...chainPair } = pair;
      if (chainPairs === fulfillmentPairs)
        chainPairs = fulfillmentPairs.slice();
      chainPairs[i] = chainPair;
    }
    plan.add({
      op: 'fulfillment_chain',
      contractContextRef: contextRef,
      evidences: evidences.map(({ key, tracesTo, keyDataSources }) => ({
        key,
        tracesTo,
        keyDataSources,
      })),
      fulfillmentPairs: chainPairs,
      breachOutcomes,
    });
  }
  rules.forEach((rule, i) => {
    if (rule.contextRef && entityIdOf(model, rule.contextRef) !== contextRef)
      fail(
        'rule.context',
        `规则 ${rule.id} 必须属于合同上下文 ${input.contractContextRef}。`,
      );
    plan.add({ op: 'merge_rule', rule: { ...rule, contextRef } }, `rules.${i}`);
  });
  fulfillmentPairs.forEach((pair, i) => {
    if ('settlementClock' in pair && pair.settlementClock)
      plan.add(
        {
          op: 'settlement_clock',
          requestRef: 'requestRef' in pair ? pair.requestRef : pair.request.key,
          confirmationRef:
            'confirmationRef' in pair ? pair.confirmationRef : pair.result.key,
          settlementClock: pair.settlementClock,
          completionRuleId: pair.completionRule?.id,
        },
        `fulfillmentPairs.${i}.settlementClock`,
      );
  });
}
