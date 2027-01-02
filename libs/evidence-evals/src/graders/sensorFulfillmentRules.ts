import { createDomainGraph, selectStoryPlans } from '@evidence/model-core';
import {
  isContextEntity,
  isEvidenceEntity,
  isFulfillmentConfirmation,
  isFulfillmentRequest,
  isPartyRole,
  isRoleEntity,
  type DomainModelDocument,
} from '@evidence/schema';
import { activationReceiptFindings } from './activationReceipt.js';
import type { CaseChecks } from './caseChecks.js';
import { dailyArrearsFindings } from './dailyArrears.js';
import {
  escrowDeadlineFindings,
  escrowReceiptFindings,
} from './escrowDeadline.js';
import { freeChangeFindings } from './freeChange.js';
import type { ReplayFinding } from './replayPrefix.js';
import type { SensorEvidence } from './sensorEvidence.js';

function skeletonIssues(
  document: DomainModelDocument,
  expected: NonNullable<CaseChecks['bilateralSkeleton']>,
): string[] {
  const graph = createDomainGraph(document);
  const contexts = document.entities.filter(
    (entity) => isContextEntity(entity) && entity.kind === 'contract',
  );
  const [context] = contexts;
  const contract = context && graph.rootContractOf(context.id);
  if (
    contexts.length !== 1 ||
    !context ||
    contract?.label !== expected.contract
  )
    return [`contract: ${expected.contract}`];

  const issues: string[] = [];
  const owned = graph.entitiesInContext(context.id);
  const roles = owned.filter(isPartyRole);
  if (
    roles.length !== 2 ||
    !roles.every(({ id }) => contract.roleRefs?.includes(id))
  )
    issues.push('party roles');
  const evidence = owned.filter(isEvidenceEntity);
  if (
    !evidence.some(({ id }) =>
      graph
        .subjectMattersOf(id)
        .some(({ label }) => label === expected.subjectMatter),
    )
  )
    issues.push(`subject matter: ${expected.subjectMatter}`);

  const allowedEvidence = new Set([contract.id]);
  const requests = new Map<string, string>();
  for (const { request, confirmation } of expected.pairs) {
    const definition = graph
      .fulfillmentDefinitions()
      .find(
        (candidate) =>
          candidate.contract?.id === contract.id &&
          (request === undefined || candidate.request.label === request) &&
          candidate.confirmations.length === 1 &&
          candidate.confirmations[0]?.label === confirmation,
      );
    if (!definition) {
      issues.push(`pair: ${confirmation}`);
      continue;
    }
    requests.set(confirmation, definition.request.id);
    allowedEvidence.add(definition.request.id);
    allowedEvidence.add(definition.confirmations[0]!.id);
  }
  for (const { label, untracedKeyData } of expected.stubs ?? []) {
    const stub = evidence.find(
      (entity) => entity.kind === 'other_evidence' && entity.label === label,
    );
    if (
      !stub ||
      !roles.some(({ id }) => id === stub.responsibleRoleRef) ||
      (untracedKeyData &&
        !stub.attributes?.some(
          (a) => a.keyData && !a.timeRole && !a.source && !a.derivedByRuleRef,
        ))
    ) {
      issues.push(`stub: ${label}`);
      continue;
    }
    allowedEvidence.add(stub.id);
  }
  if (expected.compensation) {
    const { request, originalConfirmation } = expected.compensation;
    const originalRef = requests.get(originalConfirmation);
    const outcome =
      originalRef &&
      graph
        .breachOutcomesOf(originalRef)
        .find(
          (branch) =>
            branch.kind === 'compensation_pair' &&
            branch.compensation.request.label === request &&
            branch.compensation.contract?.id === contract.id &&
            branch.compensation.confirmations.length +
              branch.compensation.confirmationRoles.length >
              0,
        );
    if (!outcome || outcome.kind !== 'compensation_pair')
      issues.push(`compensation pair: ${request}`);
    else {
      allowedEvidence.add(outcome.compensation.request.id);
      for (const confirmation of outcome.compensation.confirmations)
        allowedEvidence.add(confirmation.id);
    }
  }
  for (const entity of document.entities.filter(isEvidenceEntity)) {
    if (!allowedEvidence.has(entity.id))
      issues.push(`unexpected evidence: ${entity.label}`);
  }
  return issues;
}

export function fulfillmentTopologyIssues(
  document: DomainModelDocument,
  expected: NonNullable<CaseChecks['fulfillmentTopology']>,
): string[] {
  const graph = createDomainGraph(document);
  const confirmations = graph
    .fulfillmentConfirmations()
    .filter(({ incomingRequests }) => incomingRequests.length > 0);
  const confirmationsById = new Map(
    confirmations.map(({ entity }) => [entity.id, entity]),
  );
  const preContractRounds = () => {
    let longest = 0;
    for (const context of graph.entities()) {
      if (!isContextEntity(context) || context.kind !== 'pre_contract')
        continue;
      const depth = new Map<string, number>();
      for (const {
        evidence,
        predecessors,
        signingContracts,
      } of graph.negotiationRounds(context.id)) {
        const prior = Math.max(
          0,
          ...predecessors.map(({ id }) => depth.get(id) ?? 0),
        );
        const length =
          prior > 0
            ? prior + 1
            : !predecessors.length && evidence.kind === 'rfp'
              ? 1
              : 0;
        depth.set(evidence.id, length);
        if (
          evidence.kind === 'proposal' &&
          (!expected.terminalProposalKey ||
            (expected.terminalProposalKey === evidence.key &&
              signingContracts.length > 0))
        )
          longest = Math.max(longest, Math.floor(length / 2));
      }
    }
    return longest;
  };
  const counts = {
    minExclusiveCollections: () =>
      confirmations.filter(
        ({ topologyKind }) => topologyKind === 'exclusive_collection',
      ).length,
    minChainedConfirmations: () =>
      confirmations.filter(({ entity }) =>
        graph
          .outgoing(entity.id)
          .some(
            (edge) =>
              edge.kind === 'references' &&
              (edge.flowKind === undefined || edge.flowKind === 'primary') &&
              edge.targetRef !== entity.id &&
              confirmationsById.get(edge.targetRef)?.contextRef ===
                entity.contextRef &&
              confirmationsById.has(edge.targetRef),
          ),
      ).length,
    minSharedConfirmations: () =>
      confirmations.filter(({ topologyKind }) => topologyKind === 'shared')
        .length,
    minSingletonPairs: () => {
      const singletonIds = new Set(
        confirmations
          .filter(({ topologyKind }) => topologyKind === 'exclusive_singleton')
          .map(({ entity }) => entity.id),
      );
      return graph
        .fulfillmentDefinitions()
        .filter(
          ({ confirmations, completionRules, confirmationRoles }) =>
            completionRules.length > 0 &&
            confirmationRoles.length === 0 &&
            confirmations.length === 1 &&
            singletonIds.has(confirmations[0]!.id),
        ).length;
    },
    minReceiptGuards: () =>
      graph
        .rules()
        .filter(
          ({ kind, trigger, bindings }) =>
            kind === 'precondition' &&
            trigger?.event === 'before_write' &&
            isFulfillmentRequest(graph.getEntity(trigger.subjectRef)) &&
            Object.values(bindings).some(
              (binding) =>
                'ref' in binding &&
                isFulfillmentConfirmation(graph.getEntity(binding.ref)),
            ),
        ).length,
    minBreachObligors: () =>
      new Set(
        graph
          .fulfillmentDefinitions()
          .flatMap(({ obligorRoleRef, breachRules }) =>
            obligorRoleRef && breachRules.length ? [obligorRoleRef] : [],
          ),
      ).size,
    minCompensationPairs: () =>
      new Set(
        graph
          .fulfillmentDefinitions()
          .flatMap(({ request }) =>
            graph
              .breachOutcomesOf(request.id)
              .flatMap((branch) =>
                branch.kind === 'compensation_pair' &&
                (branch.compensation.confirmations.length ||
                  branch.compensation.confirmationRoles.length) &&
                branch.compensation.completionRules.length
                  ? [branch.compensation.request.id]
                  : [],
              ),
          ),
      ).size,
    minSubjectMatters: () =>
      new Set(
        graph
          .entities()
          .flatMap(({ id }) =>
            graph.subjectMattersOf(id).map((subject) => subject.id),
          ),
      ).size,
    minBoundaryCapabilityOutputs: () =>
      graph
        .entities()
        .filter(isEvidenceEntity)
        .flatMap(({ attributes }) => attributes ?? [])
        .filter(({ source, valueType }) => {
          if (source?.kind !== 'capability-output') return false;
          const role = graph.getEntity(source.roleRef);
          return (
            isRoleEntity(role) &&
            role.kind === 'third_party' &&
            role.capabilities?.some(
              ({ name, outputs }) =>
                name === source.operation &&
                outputs.some(
                  (output) =>
                    output.name === source.output &&
                    output.valueType === valueType,
                ),
            )
          );
        }).length,
    minProofRoles: () =>
      graph
        .entities()
        .filter((entity) => isRoleEntity(entity) && entity.kind === 'evidence')
        .length,
    minContractContexts: () =>
      graph
        .entities()
        .filter(
          (entity) =>
            isContextEntity(entity) &&
            entity.kind === 'contract' &&
            graph.rootContractOf(entity.id),
        ).length,
    minPreContractRounds: preContractRounds,
    minQueriesWithDenial: () => {
      let count = 0;
      for (const plan of selectStoryPlans(document, { rootsOnly: true })) {
        for (const { step } of plan.rows)
          if (
            step.objectKind === 'evidence' &&
            step.operation !== 'create' &&
            step.deniedActorRefs?.length
          )
            count++;
      }
      return count;
    },
  } satisfies Record<
    Exclude<
      keyof typeof expected,
      'requireSubjectMatterSnapshot' | 'singleContract' | 'terminalProposalKey'
    >,
    () => number
  >;
  const issues: string[] = [];
  if (expected.singleContract && counts.minContractContexts() !== 1)
    issues.push('singleContract: expected one rooted contract context');
  for (const key of Object.keys(counts) as (keyof typeof counts)[]) {
    const min = expected[key];
    if (min === undefined) continue;
    const count = counts[key]();
    if (count < min) issues.push(`${key}: ${count} < ${min}`);
  }
  if (
    expected.requireSubjectMatterSnapshot &&
    !graph.relationships().some(
      (edge) =>
        graph.classifyRelationshipSemantic(edge) === 'subjectMatter' &&
        graph.attributesOf(edge.sourceRef).some((field) => {
          const source = field.source;
          if (
            source?.kind === 'reference' &&
            source.entityRef === edge.targetRef &&
            graph.attribute(source.entityRef, source.attribute)
          )
            return true;
          const rule = graph.derivationRule(edge.sourceRef, field.name);
          return (
            rule?.kind === 'derivation' &&
            rule.target?.entityRef === edge.sourceRef &&
            rule.target.attribute === field.name &&
            Object.values(rule.bindings).some(
              (binding) => 'ref' in binding && binding.ref === edge.targetRef,
            )
          );
        }),
    )
  )
    issues.push('requireSubjectMatterSnapshot');
  return issues;
}

export function gradeCompletedFulfillmentPair(
  beforeDocument: DomainModelDocument,
  finalDocument: DomainModelDocument,
  checks: Pick<CaseChecks, 'completedFulfillmentPair'>,
  evidence: SensorEvidence,
) {
  const { failures, record } = evidence;
  if (checks.completedFulfillmentPair) {
    const confirmation = beforeDocument.entities.find(
      ({ key }) =>
        key === checks.completedFulfillmentPair?.existingConfirmationKey,
    );
    if (
      !confirmation ||
      !createDomainGraph(finalDocument)
        .fulfillmentDefinitions()
        .some(
          (definition) =>
            definition.contract &&
            definition.completionRules.length > 0 &&
            definition.confirmations.some(({ id }) => id === confirmation.id),
        )
    )
      failures.push('completedFulfillmentPair');
  }
  if (checks.completedFulfillmentPair)
    record('completedFulfillmentPair', 'finalDocument');
}

export function gradeFulfillment(
  finalDocument: DomainModelDocument,
  checks: Pick<
    CaseChecks,
    | 'escrowReceipt'
    | 'temporalBehavior'
    | 'fulfillmentTopology'
    | 'activationReceipt'
    | 'bilateralSkeleton'
  >,
  evidence: SensorEvidence,
) {
  const { failures, record, recordFindings } = evidence;
  if (checks.escrowReceipt)
    recordFindings(
      'escrowReceipt',
      'finalDocument',
      escrowReceiptFindings(finalDocument),
    );
  const time = checks.temporalBehavior;
  if (time) {
    try {
      let findings: ReplayFinding[];
      switch (time.mode) {
        case 'freeChange':
          findings = freeChangeFindings(
            finalDocument,
            time.hours,
            time.actions,
          );
          break;
        case 'escrowDeadline':
          findings = escrowDeadlineFindings(finalDocument, time.hours);
          break;
        case 'dailyArrears':
          findings = dailyArrearsFindings(finalDocument);
          break;
      }
      recordFindings('temporalBehavior', 'finalDocument', findings);
    } catch (error) {
      failures.push(time.mode + ' unsupported: ' + String(error));
      record('temporalBehavior', 'finalDocument', 'uncertain');
    }
  }
  if (checks.fulfillmentTopology)
    failures.push(
      ...fulfillmentTopologyIssues(
        finalDocument,
        checks.fulfillmentTopology,
      ).map((issue) => `fulfillmentTopology: ${issue}`),
    );
  if (checks.fulfillmentTopology)
    record('fulfillmentTopology', 'finalDocument');
  if (checks.activationReceipt)
    recordFindings(
      'activationReceipt',
      'finalDocument',
      activationReceiptFindings(finalDocument),
    );
  if (checks.bilateralSkeleton)
    failures.push(
      ...skeletonIssues(finalDocument, checks.bilateralSkeleton).map(
        (issue) => `bilateralSkeleton: ${issue}`,
      ),
    );
  if (checks.bilateralSkeleton) record('bilateralSkeleton', 'finalDocument');
}
