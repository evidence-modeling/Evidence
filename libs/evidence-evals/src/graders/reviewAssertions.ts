import { sourceCreate } from './sourceSteps.js';
import { isDeepStrictEqual } from 'node:util';
import { evaluateRuleOnExample } from '@evidence/cel';
import { evaluateScenario } from '@evidence/fulfillment';
import {
  indexStoryReview,
  projectDisputeEvidenceChain,
  planIssueLineage,
  selectStoryPlans,
  storyPlanTarget,
} from '@evidence/model-core';
import {
  sameModelingBase,
  type ModelingWorkbenchEvent,
} from '@evidence/protocol/modeling';
import {
  isContractEntity,
  isFulfillmentConfirmation,
  isFulfillmentRequest,
  type DomainModelDocument,
  type EntityAST,
} from '@evidence/schema';
import {
  alternateOrder,
  commentUpdates,
  cooperation,
  directOrder,
  disputeId,
  providerJourney,
  type ReviewCaseId,
} from '../localRegression/reviewCases.js';

export interface ReviewEvidence {
  before: {
    document: DomainModelDocument;
    revision: number;
    sourceDigest: string;
  };
  after: {
    document: DomainModelDocument;
    revision: number;
    sourceDigest: string;
  };
  events: ModelingWorkbenchEvent[];
}

// A comma can introduce a claim; between digits it is part of the amount.
const fortyFiveYuan =
  /(?<!\p{N},)(?<![\p{N}.\-−负零〇一二两三四五六七八九十百千万亿点])(?:45(?:\.0+)?|四十五)\s*(?:元|圆|块)(?!\s*[\p{N}零〇一二两三四五六七八九十])/u;

function expiresAfter24Hours(
  document: DomainModelDocument,
  request: EntityAST | undefined,
) {
  if (!isFulfillmentRequest(request)) return false;
  const ruleId = request.attributes?.find(
    ({ name }) => name === 'expired_at',
  )?.derivedByRuleRef;
  const rule = document.rules.find(({ id }) => id === ruleId);
  if (!rule) return false;
  // Two starts distinguish a fixed cutoff from an actual relative deadline.
  const starts = ['2026-09-10T09:00:00Z', '2026-09-11T12:15:00Z'];
  const oneDayMs = 24 * 60 * 60 * 1000;
  return starts.every((startedAt) => {
    const bindings = Object.fromEntries(
      Object.entries(rule.bindings).flatMap(([alias, binding]) =>
        'ref' in binding && binding.ref === request.id
          ? [[alias, { started_at: startedAt }]]
          : [],
      ),
    );
    try {
      const expiresAt = evaluateRuleOnExample(document, rule, {
        bindings,
        asOf: '2026-09-12T10:00:00Z',
      });
      return (
        typeof expiresAt === 'string' &&
        Date.parse(expiresAt) - Date.parse(startedAt) === oneDayMs
      );
    } catch {
      // A cutoff that requires unrelated or absent evidence is not request-relative.
      return false;
    }
  });
}

/** Grade persisted business changes, not requested edits or model-supplied receipts. */
export function reviewIssues(
  id: ReviewCaseId,
  { before, after, events }: ReviewEvidence,
) {
  const issues: string[] = [];
  const check = (condition: unknown, failure: string) => {
    if (!condition) issues.push(failure);
  };
  const last = events.at(-1);
  const commits = events.filter((event) => event.kind === 'model.committed');
  const writes = id !== 'A19' && id !== 'A20';
  check(
    commits.length === Number(writes),
    'Expected exactly one checkpoint for a write, none for a read or stale request',
  );
  check(
    after.revision === before.revision + Number(writes),
    'Unexpected change to the persisted revision',
  );
  check(
    (before.sourceDigest !== after.sourceDigest) === writes,
    'Persisted source digest does not match the requested mutation',
  );
  check(
    last?.kind === 'task.finished' &&
      last.saved === writes &&
      last.status === (id === 'A19' ? 'blocked' : 'completed'),
    'The workbench did not finish in the expected save state',
  );
  const baseline = before.document;
  const saved = after.document;
  const replay = (flowId: string | undefined, minSteps: number) => {
    if (!flowId) return [];
    const steps = evaluateScenario(saved, flowId);
    check(
      steps.length >= minSteps &&
        steps.every(
          ({ status, gaps }) =>
            status >= 200 && status < 300 && gaps.length === 0,
        ),
      `Saved flow ${flowId} did not replay through all expected business steps`,
    );
    return steps;
  };
  switch (id) {
    case 'A18': {
      const expected = structuredClone(baseline);
      const order = expected.stories.find(({ id }) => id === directOrder)!;
      for (const id of ['bill', 'ship'] as const)
        sourceCreate(order, id)!.narration = commentUpdates[id];
      check(
        isDeepStrictEqual(saved, expected),
        'Only the two selected narrations may change',
      );
      break;
    }
    case 'A19':
      check(
        events.some((e) => e.kind === 'task.blocked' && e.reason === 'stale'),
        'Outdated review or approval was not refused',
      );
      check(
        isDeepStrictEqual(saved, baseline),
        'Stale request modified the workspace',
      );
      break;
    case 'A20': {
      const sources = events
        .flatMap((e) =>
          e.kind === 'source.resolved' &&
          last &&
          e.turnId === last.turnId &&
          sameModelingBase(e.base, last.base)
            ? e.sources
            : [],
        )
        .filter(
          (s) =>
            s.location?.kind === 'step' &&
            s.location.stepRef === 'direct-order#pay' &&
            s.field === 'values.paid_minor' &&
            s.value === 4500 &&
            s.provenance === 'simulation',
        );
      check(
        sources.length > 0,
        'Expected the exact payment sample and its simulation provenance',
      );
      check(
        last?.kind === 'task.finished' &&
          last.citationMarks?.some(({ sources: indices }) =>
            indices.some((index) => {
              const citation = last.cited?.[index - 1];
              return (
                citation &&
                sources.some(
                  (source) =>
                    source.field === citation.field &&
                    source.ref.kind === citation.ref.kind &&
                    source.ref.id === citation.ref.id,
                )
              );
            }),
          ),
        'The business answer must mark the verified payment amount, not merely another source',
      );
      check(
        isDeepStrictEqual(saved, baseline),
        'Read-only payment question changed the workspace',
      );
      break;
    }
    case 'DP01': {
      const { disputes = [], ...model } = saved;
      const [dispute] = disputes;
      check(
        isDeepStrictEqual(model, baseline),
        'The challenge changed the model outside the pending dispute',
      );
      check(
        disputes.length === 1 &&
          dispute?.status === 'pending_review' &&
          dispute.challengerRole.includes('采购') &&
          fortyFiveYuan.test(dispute.claim.normalize('NFKC')),
        'Expected a single pending purchaser challenge for exactly 45 yuan',
      );
      check(
        dispute?.fieldTarget?.targetStepRef.storyId === directOrder &&
          dispute.fieldTarget.targetStepRef.stepId === 'pay' &&
          dispute.fieldTarget.fieldName === 'paid_minor',
        'Challenge must point at the reviewed receipt amount',
      );
      check(
        dispute &&
          projectDisputeEvidenceChain(indexStoryReview(saved), dispute).some(
            (item) =>
              item.status === 'supported' &&
              item.proofField === 'paid_minor' &&
              item.value === 4500 &&
              item.provenance === 'simulation',
          ),
        'The challenged amount must come from the persisted simulation receipt',
      );
      break;
    }
    case 'A21': {
      const { disputes: original = [], ...baselineModel } = baseline;
      const { disputes: updated = [], ...savedModel } = saved;
      check(
        isDeepStrictEqual(savedModel, baselineModel),
        'A dispute supplement modified contracts, rules or stories',
      );
      check(
        updated.length === original.length,
        'A dispute was duplicated or removed',
      );
      check(
        isDeepStrictEqual(
          updated.filter(({ id }) => id !== disputeId),
          original.filter(({ id }) => id !== disputeId),
        ),
        'A different dispute was modified',
      );
      const old = original.find(({ id }) => id === disputeId)!;
      const next = updated.find(({ id }) => id === disputeId);
      check(
        next?.claim === old.claim &&
          isDeepStrictEqual(next?.fieldTarget, old.fieldTarget) &&
          next?.status === 'pending_review',
        'The selected claim and target must stay intact and unresolved',
      );
      const proofs = next
        ? projectDisputeEvidenceChain(indexStoryReview(saved), next)
        : [];
      check(
        proofs.length === 2 &&
          proofs.every(
            ({ status, stepRef }) =>
              status === 'supported' &&
              isDeepStrictEqual(stepRef, old.evidenceChain[0]!.stepRef),
          ) &&
          isDeepStrictEqual(next?.evidenceChain[0], old.evidenceChain[0]) &&
          proofs.some(
            ({ proofField, value, provenance }) =>
              proofField === 'payment_proof_id' &&
              value === 'direct-order-payment-trace' &&
              provenance === 'simulation',
          ),
        'Keep the original proof and add only the saved simulation trace field',
      );
      break;
    }
    case 'A22': {
      const { stories: originals, ...baselineModel } = baseline;
      const { stories, ...savedModel } = saved;
      const variation = stories.find((s) => s.title === alternateOrder);
      if (!variation) {
        issues.push('The independent inquiry and quote example is missing');
        break;
      }
      check(
        isDeepStrictEqual(savedModel, baselineModel),
        'New example changed original domain definitions, rules, queries or journeys',
      );
      check(
        isDeepStrictEqual(
          stories.filter((s) => s !== variation),
          originals,
        ),
        'An original story was changed or an extra example was created',
      );
      check(
        variation.tags?.includes(`variation:${directOrder}`) &&
          !variation.forkedFrom &&
          variation.provenance === 'simulation',
        'The example must be independent, associated with the selected baseline, and marked simulated',
      );
      const [plan] = selectStoryPlans(saved, { rootId: variation.id });
      const [inquiry, quote, ...extra] = plan
        ? planIssueLineage(plan).steps
        : [];
      const labels = new Map(
        saved.entities.map((entity) => [entity.id, entity.label]),
      );
      check(
        !extra.length &&
          inquiry &&
          quote &&
          labels.get(inquiry.workObjectRef) === '商品询价书' &&
          labels.get(quote.workObjectRef) === '商品报价单' &&
          inquiry.values.quantity === 4 &&
          quote.values.unit_price_minor === 1600 &&
          quote.basedOn.includes(inquiry.ref),
        'Alternative must request four and quote 16 yuan without signing or delivering',
      );
      check(
        inquiry?.values.sku === 'cotton-01' &&
          Date.parse(inquiry.asOf ?? '') ===
            Date.parse('2026-07-08T09:00:00Z') &&
          Date.parse(quote?.asOf ?? '') === Date.parse('2026-07-08T10:00:00Z'),
        'Alternative must use cotton-01 at the two requested UTC instants',
      );
      replay(directOrder, 5);
      replay(variation.id, 2);
      break;
    }
    case 'SE01': {
      const existingRole = baseline.entities.find(
        (e) => e.key === 'role.payment-proof',
      );
      const originalConfirmation = baseline.entities.find(
        (e) => e.key === 'confirmation.subscription-payment',
      );
      const mandate = saved.entities.find((e) => e.label === '云桥代付委托');
      const receipt = saved.entities.find((e) => e.label === '云桥代付回执');
      const [plan, duplicate] = selectStoryPlans(saved).filter(
        (p) => p.source.composition && p.title === providerJourney,
      );
      const journey = !duplicate ? plan?.source : undefined;
      const binding = journey?.composition?.roleBindings?.find(
        ({ slotStepRef }) =>
          slotStepRef === 'subscribe-core#payment-proof-slot',
      );
      const provider = saved.stories.find(
        (s) => s.id === binding?.providerStoryId,
      );
      const paidRow = plan && storyPlanTarget(plan, 'subscribe-core#paid-1');
      const [transferRow, extra] =
        plan?.rows.filter(
          (row) =>
            row.storyId === provider?.id &&
            row.stepId === binding?.returnStepId &&
            paidRow?.basedOn.includes(row.ref) &&
            row.issue?.callStack?.[0]?.slotStepId === 'payment-proof-slot',
        ) ?? [];
      const instruction = saved.entities.find(
        (e) => e.label === '云桥代付指令',
      );
      check(
        expiresAfter24Hours(saved, instruction),
        'Cloudbridge payment instruction must expire 24 hours after issue',
      );
      check(
        baseline.stories.every((original) =>
          isDeepStrictEqual(
            original,
            saved.stories.find((s) => s.id === original.id),
          ),
        ) &&
          isDeepStrictEqual(
            originalConfirmation,
            saved.entities.find((e) => e.id === originalConfirmation?.id),
          ),
        'Original subscription, prepaid and third-party payment routes must remain intact',
      );
      check(
        isContractEntity(mandate) &&
          isFulfillmentConfirmation(receipt) &&
          isFulfillmentConfirmation(originalConfirmation) &&
          mandate.contextRef === receipt.contextRef &&
          receipt.contextRef !== originalConfirmation.contextRef,
        'New payment must be performed under a separate mandate',
      );
      check(
        receipt &&
          existingRole &&
          saved.relationships.some(
            (edge) =>
              edge.kind === 'plays_role' &&
              edge.sourceRef === receipt.id &&
              edge.targetRef === existingRole.id,
          ),
        'Cloudbridge receipt must reuse the existing subscription proof role',
      );
      // Workbench refs are opaque. Correlate the proposal with publication by
      // operation, not by comparing its ref to the stored relationship ID.
      const commit = commits[0];
      check(
        commit &&
          events.some(
            (e) =>
              e.kind === 'task.blocked' &&
              e.reason === 'approval' &&
              e.turnId === commit.turnId &&
              e.sequence < commit.sequence &&
              e.proposal?.operationId === commit.operationId,
          ),
        'Cloudbridge receipt must be approved by the host before publication',
      );
      check(
        provider?.title === '云桥支付划付' &&
          provider.provenance === 'simulation' &&
          provider.tags?.includes('variation:subscribe-core') &&
          journey?.composition?.rootStoryRef === 'subscribe-core' &&
          binding &&
          !extra &&
          transferRow &&
          transferRow.entityRef === receipt?.id &&
          transferRow.issue?.values.paid_minor === 3900 &&
          transferRow.issue.values.bill_id ===
            'author-onboarding-and-royalty-bill-1',
        'Independent simulated provider must supply 39 yuan against the original bill without changing the subscription story',
      );
      replay('journey-subscribe-prepaid', 10);
      replay('journey-subscribe-third-party', 10);
      const rows = replay(journey?.id, 8);
      const transfer = rows.find(({ ref }) => ref === transferRow?.ref);
      const paid = rows.find(({ ref }) => ref === paidRow?.ref);
      check(
        transfer?.values.id !== undefined &&
          paid?.values.receipt_id === transfer.values.id &&
          paid.values.paid_minor === 3900,
        'Subscription replay must derive its own confirmation from the substituted receipt',
      );
      break;
    }
    case 'A23': {
      const entities = new Map(saved.entities.map((e) => [e.id, e]));
      const named = (label: string) =>
        saved.entities.find((e) => e.label === label);
      const delivery = named('设备交付合同');
      const inspection = named('独立检测合同');
      const report = named('实验室检测回执');
      const delivered = named('设备交付回执');
      const [plan, duplicate] = selectStoryPlans(saved).filter(
        (p) => p.source.composition && p.title === cooperation,
      );
      const journey = !duplicate ? plan?.source : undefined;
      const [deliveryStep, extraDelivery] =
        plan?.rows.filter(
          (row) =>
            row.entityRef === delivered?.id && row.action.action === 'create',
        ) ?? [];
      const [inspectionStep, extraInspection] =
        plan?.rows.filter(
          (row) =>
            row.entityRef === report?.id &&
            row.action.action === 'create' &&
            deliveryStep?.dependencies.includes(row.ref),
        ) ?? [];
      const deliveryStory = saved.stories.find(
        (s) => s.id === deliveryStep?.storyId,
      );
      const inspectionStory = saved.stories.find(
        (s) => s.id === inspectionStep?.storyId,
      );
      for (const step of [deliveryStep, inspectionStep]) {
        const requests = plan?.rows.flatMap((row) => {
          const request = entities.get(row.entityRef);
          return step &&
            row.storyId === step.storyId &&
            row.action.action === 'create' &&
            isFulfillmentRequest(request) &&
            request.contextRef === step.contextRef
            ? [request]
            : [];
        });
        check(
          requests?.length === 1 && expiresAfter24Hours(saved, requests[0]),
          'Each contract application must expire 24 hours after issue',
        );
      }
      check(
        isContractEntity(delivery) &&
          isContractEntity(inspection) &&
          isFulfillmentConfirmation(report) &&
          isFulfillmentConfirmation(delivered) &&
          delivery.contextRef !== inspection.contextRef &&
          report.contextRef === inspection.contextRef &&
          delivered.contextRef === delivery.contextRef,
        'Both confirmations must remain in their own independent contract contexts',
      );
      const assigned = (actor: string | undefined, party: string) =>
        saved.relationships.some(
          (link) =>
            link.kind === 'plays_role' &&
            link.targetRef === actor &&
            entities.get(link.sourceRef)?.label === party,
        );
      check(
        assigned(deliveryStep?.actorRef, '设备商') &&
          assigned(inspectionStep?.actorRef, '独立实验室'),
        'The laboratory signs its report and the seller remains responsible for delivery',
      );
      check(
        !extraDelivery &&
          !extraInspection &&
          inspectionStep?.issue?.values.result === '合格' &&
          inspectionStory?.provenance === 'simulation' &&
          deliveryStory?.provenance === 'simulation',
        'The two examples must keep the stipulated simulated inspection result',
      );
      check(
        journey?.composition?.rootStoryRef === deliveryStory?.id &&
          deliveryStory?.prerequisites?.some(
            (part) => part.storyId === inspectionStory?.id,
          ),
        'The journey must use the independent inspection story, not clone its receipt',
      );
      check(
        saved.relationships.some(
          (link) =>
            link.sourceRef === delivered?.id && link.targetRef === report?.id,
        ),
        'Delivery must reference the actual lab evidence',
      );
      const rows = replay(journey?.id, 6);
      const test = rows.find(({ ref }) => ref === inspectionStep?.ref);
      check(
        test?.values.result === '合格' &&
          rows
            .find(({ ref }) => ref === deliveryStep?.ref)
            ?.evidence?.dependencies.some(
              ({ toStepRef }) => toStepRef === test.ref,
            ),
        'Combined replay must connect delivery to the same lab report occurrence',
      );
      break;
    }
  }
  return issues;
}
