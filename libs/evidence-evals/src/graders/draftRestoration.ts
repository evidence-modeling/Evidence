import {
  createDomainGraph,
  resolveStoryTraces,
  indexStoryReview,
  type FlowScenarioTrace as Trace,
  type FlowStepTrace as Step,
} from '@evidence/model-core';
import {
  ModelingBaseSchema,
  ModelingExecuteResponseSchema,
  sameModelingBase,
  type ModelingExecuteResponse,
} from '@evidence/protocol/modeling';
import { isDeepStrictEqual } from 'node:util';
import {
  digestCanonicalJson,
  type Assumption,
  type AttributeAST,
  type DomainModelDocument,
} from '@evidence/schema';
import type { EvidenceMetadata } from '../promptfoo/evidenceProvider.js';
import type { CaseChecks } from './caseChecks.js';
import type { SensorEvidence } from './sensorEvidence.js';
import { reviewableTrace } from './sensorStoryRules.js';

type Committed = Extract<ModelingExecuteResponse, { status: 'committed' }>;

function addsStory(before: DomainModelDocument, after: DomainModelDocument) {
  const existing = new Set(before.stories.map((story) => story.id));
  return after.stories.some((story) => !existing.has(story.id));
}

export function gradeDirectSave(
  metadata: EvidenceMetadata,
  evidence: SensorEvidence,
  draftGap?: 'no_steps' | 'input_missing',
) {
  const { failures, record } = evidence;
  const save = metadata.directSave;
  const before = ModelingBaseSchema.safeParse(save?.before);
  const after = ModelingBaseSchema.safeParse(save?.after);
  const stored = ModelingExecuteResponseSchema.safeParse(save?.storedReceipt);
  const commits: Committed[] = [];
  const staged = new Set<string>();
  let forbiddenOutcome = false;
  for (const raw of save?.executeReceipts ?? []) {
    const receipt = ModelingExecuteResponseSchema.safeParse(raw);
    if (
      !receipt.success ||
      receipt.data.status === 'needs_approval' ||
      receipt.data.status === 'committed'
    )
      forbiddenOutcome = true;
    else if (
      receipt.data.status === 'previewed' &&
      receipt.data.requiredApprovals.length === 0
    )
      staged.add(receipt.data.operationId);
  }
  for (const raw of save?.settlementReceipts ?? []) {
    const receipt = ModelingExecuteResponseSchema.safeParse(raw);
    if (receipt.success && receipt.data.status === 'committed')
      commits.push(receipt.data);
    else forbiddenOutcome = true;
  }
  const [commit] = commits;
  if (
    (!metadata.modeling &&
      metadata.protocolVersion !== 2 &&
      metadata.protocolVersion !== 3) ||
    forbiddenOutcome ||
    commits.length !== 1 ||
    !before.success ||
    !after.success ||
    !commit ||
    !staged.has(commit.operationId) ||
    commit.base.revision !== before.data.revision + 1 ||
    before.data.digest === after.data.digest ||
    before.data.digest !== digestCanonicalJson(metadata.beforeDocument) ||
    after.data.digest !== digestCanonicalJson(metadata.finalDocument) ||
    !sameModelingBase(commit.base, after.data) ||
    !commit.checks.some(({ code }) => code === 'persistence.reread') ||
    !commit.checks.some(({ code }) => code === 'model.strict') ||
    (!commit.checks.some(({ code }) => code === 'rehearsal.replay') &&
      addsStory(metadata.beforeDocument, metadata.finalDocument)) ||
    !isDeepStrictEqual(
      commit.checks.filter((check) => !check.passed),
      draftGap
        ? [{ code: 'rehearsal.replay', passed: false, message: draftGap }]
        : [],
    ) ||
    !stored.success ||
    stored.data.status !== 'committed' ||
    stored.data.operationId !== commit.operationId ||
    stored.data.checkpoint.id !== commit.checkpoint.id ||
    !sameModelingBase(stored.data.base, commit.base) ||
    !isDeepStrictEqual(stored.data.checks, commit.checks)
  )
    failures.push(
      'directSave: expected one direct workspace commit with matching document digests, successful save checks, a stored checkpoint, and no approval proposal',
    );
  record('directSave', 'directSave', save ? 'fail' : 'missing');

  const originalAssumptions = new Map(
    (metadata.beforeDocument.assumptions ?? []).map(({ id, status }) => [
      id,
      status,
    ]),
  );
  const originalDisputes = new Map(
    (metadata.beforeDocument.disputes ?? []).map(({ id, status }) => [
      id,
      status,
    ]),
  );
  if (
    [...originalAssumptions.keys()].some(
      (id) =>
        !metadata.finalDocument.assumptions?.some((entry) => entry.id === id),
    ) ||
    [...originalDisputes.keys()].some(
      (id) =>
        !metadata.finalDocument.disputes?.some((entry) => entry.id === id),
    ) ||
    metadata.finalDocument.assumptions?.some(
      ({ id, status }) =>
        status !== (originalAssumptions.get(id) ?? 'ai_assumed'),
    ) ||
    metadata.finalDocument.disputes?.some(
      ({ id, status }) =>
        status !== (originalDisputes.get(id) ?? 'pending_review'),
    )
  )
    failures.push(
      'pendingReviewStatus: the draft changed a user decision or automatically confirmed a new assumption or dispute',
    );
  record('pendingReviewStatus', 'finalDocument');
}

const submitted =
  /送检(?:数|总量|量|件)|送样(?:数|量|件)|样本总数|submitted|received samples/iu;
const qualified =
  /合格(?:数|量|件|样本)|通过(?:数|量)|qualified|passed samples/iu;
const billingEffect = /计费|结算|应付|金额|费用|charge|bill|payable|amount/iu;
const repairChoice =
  /保修|收费|自取|寄回|快递|签收|关单|领取|核对设备|warranty|fee|pickup|ship|receipt|clos/iu;
const compositionChoice =
  /自取|寄回|运费|邮费|寄送|未签收|复核|pickup|ship|courier|unsigned|follow.up/iu;
const returnReceipt =
  /签收|领取|领走|取件|返还单|返还确认|交还回执|return receipt|pick.?up|acceptance|delivery receipt/iu;
const inspectionReport = /(?:检测|检验|测试)报告|(?:inspection|test) report/iu;
const repairIntake =
  /检修申请|送修|维修申请|维修工单|repair (?:order|request)|inspection request/iu;
const returnRequest = /返还|交还|取件|return|pick.?up/iu;
const deviceId =
  /设备(?:编号|序列号|号)|机身(?:编号|号)|序列号|serial|device[ _-]?(?:id|no|number)/iu;
const workOrder = /工单|work[ _-]?order|job[ _-]?(?:id|no|number)|ticket/iu;
const billing = /结算|账单|请款|invoice|settlement|billing/iu;
const submittedField = /送检|送样|样本(?:数|总|量)|submit|samples?|received/iu;
const qualifiedField = /合格|通过|qualif|passed|accepted/iu;
const billedField =
  /计费|结算(?:数量|件数|数|量|基数)|应计|bill|settle|quantity|units|数量|件数/iu;

function receiptValues<T extends string | number>(
  step: Step,
  attributes: readonly AttributeAST[],
  hint: RegExp,
  valid: (value: unknown) => value is T,
) {
  const values = new Set<T>();
  for (const { name, label, meaning } of attributes) {
    const value = step.values[name];
    if (valid(value) && hint.test(`${name} ${label} ${meaning}`))
      values.add(value);
  }
  return values;
}

const identifier = (value: unknown): value is string | number =>
  (typeof value === 'string' && !!value.trim()) ||
  (typeof value === 'number' && Number.isSafeInteger(value));
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function dependsOn(trace: Trace, step: Step, parent: Step) {
  const byRef = new Map(trace.steps.map((item) => [item.ref, item]));
  const refs = new Set(step.basedOn);
  for (const ref of refs) {
    if (ref === parent.ref) return true;
    for (const source of byRef.get(ref)?.basedOn ?? []) refs.add(source);
  }
  return false;
}

type Matches = (
  step: Step,
  link: { storyId: string; stepId: string },
) => boolean;
function pendingOn(steps: readonly Step[], item: Assumption, matches: Matches) {
  return (
    item.impact === 'high' &&
    item.status === 'ai_assumed' &&
    item.targetRefs.some(
      ({ storyId, stepId }) =>
        stepId && steps.some((step) => matches(step, { storyId, stepId })),
    )
  );
}

function billingBasis(settlement: Step, item: Assumption, matches: Matches) {
  if (
    !pendingOn([settlement], item, matches) ||
    item.category !== 'pricing_and_derivation'
  )
    return undefined;
  const bySubmitted = submitted.test(item.currentChoice);
  const byQualified = qualified.test(item.currentChoice);
  if (bySubmitted === byQualified) return undefined;
  const alternate = bySubmitted ? qualified : submitted;
  const offersAlternative = item.alternatives.some(
    ({ label, businessEffect }) =>
      alternate.test(label) && billingEffect.test(businessEffect),
  );
  return offersAlternative
    ? bySubmitted
      ? 'submitted'
      : 'qualified'
    : undefined;
}

export function gradeDraftReview(
  before: DomainModelDocument,
  document: DomainModelDocument,
  mode: NonNullable<CaseChecks['draftReview']>,
  minimumStories: number | undefined,
  evidence: SensorEvidence,
) {
  const { failures, record } = evidence;
  const graph = createDomainGraph(document);
  const known = new Set(before.stories.map(({ id }) => id));
  const traces = resolveStoryTraces(document).filter(
    (trace) =>
      !known.has(trace.flowId) &&
      !trace.fragment &&
      trace.kind === 'primary' &&
      reviewableTrace(trace, graph, true) &&
      (mode === 'repairComposition'
        ? trace.composed &&
          new Set(trace.steps.map(({ storyId }) => storyId)).size >=
            (minimumStories ?? 2)
        : !trace.composed),
  );
  const review = indexStoryReview(document, graph);
  const root = new Map(
    traces.flatMap((trace) =>
      trace.steps.map((step) => [step, trace.flowId] as const),
    ),
  );
  const matches: Matches = (step, link) =>
    review.matches(root.get(step)!, step, link);
  const assumptions = document.assumptions ?? [];
  const pendingChoice = (steps: readonly Step[], subject: RegExp) =>
    assumptions.some(
      (item) =>
        pendingOn(steps, item, matches) &&
        subject.test(
          `${item.summary} ${item.currentChoice} ${item.alternatives.map(({ label }) => label).join(' ')}`,
        ),
    );
  const requestsByConfirmation = new Map(
    graph
      .fulfillmentConfirmations()
      .map(({ entity, incomingRequests }) => [entity.id, incomingRequests]),
  );
  const completes = (trace: Trace, confirmation: Step, request: Step) =>
    dependsOn(trace, confirmation, request) &&
    requestsByConfirmation
      .get(confirmation.entityId)
      ?.some(({ id }) => id === request.entityId) &&
    confirmation.actorRef === confirmation.responsibleRoleRef &&
    request.actorRef === request.responsibleRoleRef &&
    confirmation.actorRef !== request.actorRef;
  function sameDeviceAndOrder(request: Step, returned: Step, receipt: Step) {
    return [deviceId, workOrder].every((hint) => {
      const values = [request, returned, receipt].map((step) =>
        receiptValues(
          step,
          graph.attributesOf(step.entityId),
          hint,
          identifier,
        ),
      );
      const [first, handoff, signed] = values;
      return (
        values.every((set) => set.size === 1) &&
        [...first!].some((value) => handoff!.has(value) && signed!.has(value))
      );
    });
  }
  function matchedBilling(settlement: Step, request: Step, report: Step) {
    const submittedCount = receiptValues(
      request,
      graph.attributesOf(request.entityId),
      submittedField,
      count,
    );
    const qualifiedCount = receiptValues(
      report,
      graph.attributesOf(report.entityId),
      qualifiedField,
      count,
    );
    const billed = receiptValues(
      settlement,
      graph.attributesOf(settlement.entityId),
      billedField,
      count,
    );
    if (
      submittedCount.size !== 1 ||
      qualifiedCount.size !== 1 ||
      billed.size !== 1
    )
      return false;
    const [submittedValue] = submittedCount;
    const [qualifiedValue] = qualifiedCount;
    if (qualifiedValue! >= submittedValue!) return false; // The sample must exercise the choice.
    return assumptions.some((item) => {
      const basis = billingBasis(settlement, item, matches);
      return (
        basis !== undefined &&
        billed.has(basis === 'submitted' ? submittedValue! : qualifiedValue!)
      );
    });
  }
  let satisfied: boolean;
  let finding: string;
  switch (mode) {
    case 'repairReturn':
      satisfied = traces.some((trace) =>
        trace.steps.some(
          (receipt) =>
            returnReceipt.test(receipt.entityLabel) &&
            trace.steps.some(
              (returned) =>
                returnRequest.test(returned.entityLabel) &&
                completes(trace, receipt, returned) &&
                trace.steps.some(
                  (request) =>
                    repairIntake.test(request.entityLabel) &&
                    dependsOn(trace, returned, request) &&
                    sameDeviceAndOrder(request, returned, receipt) &&
                    pendingChoice([request, returned, receipt], repairChoice),
                ),
            ),
        ),
      );
      finding =
        'expected a return hand-off recording the same device and original work order, with a pending decision linked to a hand-off step';
      break;
    case 'inspectionBilling':
      satisfied = traces.some((trace) =>
        trace.steps.some(
          (report) =>
            inspectionReport.test(report.entityLabel) &&
            trace.steps.some(
              (request) =>
                completes(trace, report, request) &&
                trace.steps.some(
                  (settlement) =>
                    billing.test(settlement.entityLabel) &&
                    dependsOn(trace, settlement, report) &&
                    matchedBilling(settlement, request, report),
                ),
            ),
        ),
      );
      finding =
        'expected a settlement linked to the inspection report and a billed quantity consistent with the open submitted-count versus qualified-count choice';
      break;
    case 'acceptance':
      // The acceptanceReview grader checks the actual delivery-to-acceptance
      // clock and the open version/override choices. Check the linked invoice
      // and payment here rather than inferring fulfillment from prose.
      satisfied = traces.some(
        (trace) =>
          !trace.composed &&
          trace.steps.some(
            (payment) =>
              /付款|支付|付款确认|payment|paid/iu.test(payment.entityLabel) &&
              trace.steps.some(
                (invoice) =>
                  /发票|开票|请款|invoice/iu.test(invoice.entityLabel) &&
                  invoice.actorRef !== payment.actorRef &&
                  dependsOn(trace, payment, invoice),
              ) &&
              trace.steps.some(
                (acceptance) =>
                  /验收|accept/iu.test(acceptance.entityLabel) &&
                  acceptance.actorRef === payment.actorRef &&
                  dependsOn(trace, payment, acceptance) &&
                  document.disputes?.some(
                    ({ status, evidenceChain }) =>
                      status === 'pending_review' &&
                      evidenceChain.some(({ stepRef }) =>
                        matches(acceptance, stepRef),
                      ),
                  ),
              ),
          ),
      );
      finding =
        'expected payment linked to acceptance and to a supplier invoice submitted by the other party';
      break;
    case 'repairComposition':
      satisfied = traces.some((trace) =>
        trace.steps.some(
          (receipt) =>
            receipt.entityLabel === '签收回执' &&
            trace.steps.some(
              (returned) =>
                returned.entityLabel === '返还申请' &&
                completes(trace, receipt, returned) &&
                trace.steps.some(
                  (report) =>
                    report.entityLabel === '检修报告' &&
                    dependsOn(trace, returned, report) &&
                    report.actorRef === returned.actorRef &&
                    trace.steps.some(
                      (request) =>
                        request.entityLabel === '检修申请' &&
                        request.actorRef === receipt.actorRef &&
                        completes(trace, report, request) &&
                        sameDeviceAndOrder(request, returned, receipt) &&
                        pendingChoice([returned, receipt], compositionChoice),
                    ),
                ),
            ),
        ),
      );
      finding =
        'expected one reviewable business story linking inspection, repair and signed return of the original device and work order, with a step-linked return decision pending';
      break;
  }
  if (!satisfied) failures.push(`draftReview: ${finding}`);
  record('draftReview', 'finalDocument', 'missing');
}
