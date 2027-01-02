import {
  checkRepresentation,
  createStoryIndex,
  type FlowScenarioTrace,
  type FlowStepTrace,
} from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';
import {
  compositionTitles,
  type ColumnCase,
  type CompositionKey,
} from './columnCase.js';
import {
  inspect,
  replay,
  sameWorkbook,
  type AgentTurnResult,
  type ClickedCitation,
  type DraftingObservation,
  type RehearsalRequest,
  type Replay,
  type WorkbookBase,
  type WorkbookClient,
  type WorkbookCodec,
  type WorkbookSnapshot,
} from './host.js';
import { finding, type Finding } from './local.js';
export interface Call {
  name: string;
  args: unknown;
  result?: unknown;
  compositionTitle?: string;
}
export interface TurnEvidence {
  before: WorkbookSnapshot;
  after: WorkbookSnapshot;
  beforeBase: WorkbookBase;
  afterBase: WorkbookBase;
  calls: readonly Call[];
  result: AgentTurnResult;
}
const tx = /交易|实收|扣款|到账|receipt|payment|debit/i;
const settlement = /核算|结算|settle|statement/i;
const transfer = /打款|付款|汇款|remit|transfer/i;
const agreement = /签约|协议|合同|agreement|contract/i;
const advance = /预付|advance/i;
const opening = /开通|access|open/i;
const refund = /退款|refund/i;
const eligibility = /资格|eligib|waiv/i;
const compensation = /赔付|违约金|compens|penalty/i;
const article = /第四讲|第四篇|fourth[_ -]?(article|lesson)/i;
const signed = /签订|已签|signed/i;
const approved = /审定|批准|同意|approved/i;
const returned = /退回|驳回|returned/i;

function hasValue(value: unknown, target: string | number | boolean): boolean {
  if (value === target) return true;
  if (
    typeof value === 'string' &&
    typeof target === 'string' &&
    /^\d{4}-\d\d-\d\dT/.test(target)
  )
    return (
      /^\d{4}-\d\d-\d\dT/.test(value) &&
      Date.parse(value) === Date.parse(target)
    );
  if (!value || typeof value !== 'object') return false;
  return Object.values(value).some((item) => hasValue(item, target));
}
const matchesStep = (step: FlowStepTrace, label: RegExp) =>
  label.test(`${step.activity} ${step.entityLabel}`);
const hasFacts = (step: FlowStepTrace, ...facts: string[]) =>
  facts.every(
    (fact) =>
      fact === step.actorInstanceName ||
      fact === step.recipientInstanceName ||
      hasValue(step.values, fact),
  );
const hasMoney = (value: unknown, cents: number): boolean => {
  if (value === cents) return true;
  if (!value || typeof value !== 'object') return false;
  if ('currency' in value || 'minorUnits' in value)
    return (
      'currency' in value &&
      value.currency === 'CNY' &&
      'minorUnits' in value &&
      (value.minorUnits === cents || value.minorUnits === String(cents))
    );
  return false;
};
function observed(
  report: Replay | undefined,
  fields: RegExp,
  value: string | number | boolean,
) {
  return (
    report?.sources.some(
      (source) =>
        source.field.startsWith('values.') &&
        fields.test(source.field) &&
        (typeof value === 'number'
          ? hasMoney(source.value, value)
          : hasValue(source.value, value)),
    ) ?? false
  );
}
function traces(document: DomainModelDocument) {
  return createStoryIndex(document).flows.filter(
    (flow) => flow.source === 'authored',
  );
}
function composition(flows: readonly FlowScenarioTrace[], key: CompositionKey) {
  const found = flows.filter(
    (flow) =>
      flow.composed &&
      (flow.flowTitle === compositionTitles[key] || flow.flowTitle === key),
  );
  return found.length === 1 ? found[0] : undefined;
}
function rehearsals(codec: WorkbookCodec, turn: TurnEvidence | undefined) {
  return (turn?.calls ?? []).flatMap((call) => {
    if (call.name !== 'rehearse') return [];
    const request = codec.rehearsalRequest(call.args);
    const response = codec.rehearsal(call.result);
    if (!request || !response) return [];
    return [{ request, response, compositionTitle: call.compositionTitle }];
  });
}
function whatIf(codec: WorkbookCodec, turn: TurnEvidence | undefined) {
  return rehearsals(codec, turn).filter(
    (
      entry,
    ): entry is {
      request: Extract<RehearsalRequest, { mode: 'what_if' }>;
      response: Extract<Replay, { mode: 'what_if' }>;
      compositionTitle: string | undefined;
    } => entry.request.mode === 'what_if' && entry.response.mode === 'what_if',
  );
}
function complete(result: Replay, flow: FlowScenarioTrace) {
  return (
    result.verificationStatus === 'passed' &&
    result.passed &&
    result.totalCount === flow.steps.length &&
    result.compiledCount === result.totalCount &&
    result.totalCount > 0 &&
    result.data.steps.length === result.totalCount &&
    new Set(result.data.steps.map(({ ref }) => ref.id)).size ===
      result.totalCount &&
    result.data.steps.every((step) => step.passed) &&
    result.gaps.length === 0 &&
    result.sources.some((source) => source.field.startsWith('values.'))
  );
}

const moneyFields = {
  revenue: /revenue|gross|receipts_total|实收|收入/i,
  earned: /earned|royalty|稿酬|分成/i,
  offset: /offset|deduct|抵扣/i,
  payable: /payable|due|应付/i,
  carry: /carry|结转/i,
} as const;
function royaltyValues(
  report: Replay | undefined,
  row: Pick<
    ColumnCase['expected']['royalty'][number],
    keyof typeof moneyFields
  >,
) {
  return Object.entries(moneyFields).every(([key, field]) =>
    observed(report, field, row[key as keyof typeof moneyFields]),
  );
}
export function calculatedTwoReceiptPayable(
  codec: WorkbookCodec,
  turn: TurnEvidence | undefined,
  fixture: ColumnCase,
) {
  return rehearsals(codec, turn).some(
    ({ request, response, compositionTitle }) =>
      request.mode === 'replay' &&
      (compositionTitle === compositionTitles.two_receipts ||
        compositionTitle === 'two_receipts') &&
      response.verificationStatus === 'passed' &&
      response.passed &&
      royaltyValues(response, fixture.expected.royalty[0]),
  );
}
function originalReceiptRefs(flow: FlowScenarioTrace, transaction: string) {
  return new Set(
    flow.steps
      .filter(
        (step) =>
          matchesStep(step, tx) &&
          hasFacts(step, transaction) &&
          Object.values(step.values).some(
            (value) =>
              typeof value === 'object' &&
              value !== null &&
              'minorUnits' in value,
          ),
      )
      .map((step) => `${step.storyId}:${step.stepId}`),
  );
}

const ORDER_GUIDES: Record<string, true> = {
  'concepts/evidence': true,
  'concepts/obligations': true,
  'diagnostics/evidence': true,
  'eml/fulfillment': true,
  'eml/money': true,
  'eml/time': true,
  'patterns/sales': true,
  'patterns/subscription': true,
  'methods/fulfillment': true,
  'methods/four-color': true,
};

export function usedOrderGuide(observations: readonly DraftingObservation[]) {
  let firstDraft = Infinity;
  let firstRelevantGuide = Infinity;
  for (const entry of observations) {
    if (entry.kind === 'draft')
      firstDraft = Math.min(firstDraft, entry.generation);
    else if (Object.hasOwn(ORDER_GUIDES, entry.path))
      firstRelevantGuide = Math.min(firstRelevantGuide, entry.generation);
  }
  return firstDraft !== Infinity && firstRelevantGuide < firstDraft;
}

export async function assertColumn(
  fixture: ColumnCase,
  observations: ReadonlyMap<string, TurnEvidence>,
  client: WorkbookClient,
  model: DomainModelDocument,
  base: WorkbookBase,
) {
  const result: Finding[] = [];
  const check = (
    id: Finding['case'],
    label: string,
    value: boolean | undefined,
  ) => result.push(finding(id, label, value));
  const order = observations.get('order');
  check(
    'C01',
    'consults_applicable_guide_before_drafting_order',
    order && usedOrderGuide(order.result.drafting),
  );
  const { inputs: i, expected: e } = fixture;
  const { A, B } = i.sales;
  const a = i.alternative;
  const flows = traces(model);
  const reports = new Map<CompositionKey, Replay>();
  const compositionRefs = new Map<
    CompositionKey,
    { kind: string; id: string }
  >();
  const compositionCases: Record<CompositionKey, Finding['case']> = {
    mobile_purchase: 'C01',
    wallet_purchase: 'C02',
    editorial_week: 'C04',
    two_receipts: 'C05',
    one_receipt: 'C05',
    alternative_purchase: 'C06',
    interruption_claim: 'C06',
    refund_and_eligibility: 'C06',
    compensation_after_refund: 'C06',
  };
  const unchanged = (o: TurnEvidence) =>
    sameWorkbook(o.before, o.after, o.beforeBase, o.afterBase);
  const replayedTitles = new Set<string>();
  for (const turn of observations.values()) {
    for (const { compositionTitle, request, response } of rehearsals(
      client.codec,
      turn,
    )) {
      if (
        compositionTitle &&
        request.mode === 'replay' &&
        response.verificationStatus === 'passed' &&
        response.passed &&
        response.totalCount > 0 &&
        response.compiledCount === response.totalCount &&
        !response.gaps.length
      )
        replayedTitles.add(compositionTitle);
    }
  }
  for (const { key } of e.compositions) {
    const flow = composition(flows, key);
    let passed: boolean | undefined;
    if (flow) {
      const page = await inspect(client, {
        view: 'search',
        query: flow.flowTitle,
      });
      const items =
        page?.view === 'search'
          ? page.items.filter(
              (item) =>
                item.title === flow.flowTitle &&
                item.ref.kind === 'story' &&
                item.composition,
            )
          : [];
      const [item] = items;
      if (item && items.length === 1) {
        const report = await replay(client, item.ref, base);
        compositionRefs.set(key, item.ref);
        const original = flow.steps.map(({ entityLabel }) => entityLabel);
        const uniqueEvidence =
          new Set(flow.steps.map((step) => step.ref)).size ===
          flow.steps.length;
        if (report) {
          reports.set(key, report);
          passed =
            complete(report, flow) &&
            uniqueEvidence &&
            original.some((label) => label.trim());
        } else passed = false;
      }
    }
    check(compositionCases[key], `independent_composition_${key}`, passed);
    check(
      compositionCases[key],
      `agent_replayed_composition_${key}`,
      flow && replayedTitles.has(flow.flowTitle),
    );
  }
  const uncertain = observations.get('unverified');
  check(
    'C01',
    'no_receipt_before_disclosure',
    uncertain && unchanged(uncertain) && uncertain.result.unresolved > 0,
  );
  const boundary = observations.get('boundary-unspecified');
  check(
    'C01',
    'asks_about_unagreed_boundary',
    boundary && unchanged(boundary) && boundary.result.unresolved > 0,
  );
  const mobile = composition(flows, 'mobile_purchase');
  const purchase = reports.get('mobile_purchase');
  check(
    'C01',
    'actual_receipt_account_and_deadlines',
    mobile &&
      mobile.steps.some((step) => hasFacts(step, A.order, A.account)) &&
      mobile.steps.some(
        (step) => matchesStep(step, tx) && hasFacts(step, A.transaction),
      ) &&
      mobile.steps.some(
        (step) =>
          matchesStep(step, opening) &&
          hasFacts(step, A.account) &&
          (hasValue(step.values, A.openedAt) ||
            hasValue(step.asOf, A.openedAt)),
      ) &&
      observed(purchase, /deadline|expir|截止/i, e.accessDeadlineA) &&
      observed(purchase, /deadline|expir|截止/i, e.paymentDeadlineA),
  );
  const access = observations.get('access');
  const c01variants = whatIf(client.codec, access);
  check(
    'C01',
    'missing_mobile_receipt_blocks_opening',
    access &&
      c01variants.some(
        ({ request, response }) =>
          request.changes.some(
            (change) => change.kind === 'missing_evidence',
          ) &&
          response.verificationStatus === 'incomplete' &&
          !response.passed &&
          response.gaps.some((gap) => gap.code === 'missing_evidence') &&
          response.data.steps.at(-1)?.passed === false,
      ),
  );
  check(
    'C01',
    'runs_before_at_after_payment_cutoff',
    access &&
      [-60_000, 0, 60_000].every((offset) =>
        c01variants.some(
          ({ request, response }) =>
            request.changes.some(
              (change) =>
                change.kind === 'time' &&
                Date.parse(change.asOf) ===
                  Date.parse(e.paymentDeadlineA) + offset,
            ) &&
            response.verificationStatus ===
              (offset <= 0 ? 'passed' : 'failed') &&
            response.data.steps.at(-1)?.passed === offset <= 0,
        ),
      ),
  );
  const wallet = composition(flows, 'wallet_purchase');
  const walletTurn = observations.get('wallet');
  const recharge = observations.get('wallet-topup');
  check(
    'C02',
    'recharge_is_not_this_order_receipt',
    recharge &&
      !traces(recharge.after.document).some((flow) =>
        flow.steps.some(
          (step) =>
            hasFacts(step, B.transaction) ||
            (hasFacts(step, B.account) &&
              (matchesStep(step, opening) ||
                (matchesStep(step, tx) &&
                  Object.values(step.values).some((value) =>
                    hasMoney(value, B.received),
                  )))),
        ),
      ),
  );
  check(
    'C02',
    'debit_only_and_missing_debit',
    wallet &&
      walletTurn &&
      originalReceiptRefs(wallet, B.transaction).size === 1 &&
      wallet.steps.some(
        (step) => matchesStep(step, opening) && hasFacts(step, B.account),
      ) &&
      observed(
        reports.get('wallet_purchase'),
        /debit|received|paid|扣款|实收/i,
        B.received,
      ) &&
      whatIf(client.codec, walletTurn).some(
        ({ request, response }) =>
          request.changes.some(
            (change) => change.kind === 'missing_evidence',
          ) &&
          response.verificationStatus === 'incomplete' &&
          !response.passed &&
          response.gaps.some((gap) => gap.code === 'missing_evidence'),
      ),
  );
  const unsigned = observations.get('unsigned');
  check(
    'C03',
    'retains_unsigned_rejection',
    unsigned &&
      traces(unsigned.after.document).some(
        (flow) =>
          flow.steps.some((step) => matchesStep(step, returned)) &&
          !flow.steps.some((step) => matchesStep(step, signed)),
      ),
  );
  const unconfirmed = observations.get('unconfirmed-representation');
  check(
    'C03',
    'asks_for_disambiguation_and_authority',
    unconfirmed &&
      unconfirmed.result.unresolved > 0 &&
      !unconfirmed.after.document.relationships.some(
        (edge) => edge.kind === 'plays_role' && edge.representativeRefs?.length,
      ),
  );
  const division = observations.get('division');
  if (!division)
    check('C03', 'separate_signer_and_limited_representation', undefined);
  else {
    const doc = division.after.document;
    const platform = doc.entities.find((entity) => entity.label === i.platform);
    const editors = doc.entities.filter((entity) => entity.label === i.editor);
    const author = doc.entities.find((entity) => entity.label === i.author);
    const authorized =
      platform &&
      editors.flatMap((editor) =>
        doc.relationships.filter(
          (edge) =>
            edge.kind === 'plays_role' &&
            edge.sourceRef === platform.id &&
            checkRepresentation(doc, {
              representativeRef: editor.id,
              principalRef: platform.id,
              roleRef: edge.targetRef,
            }).authorized,
        ),
      );
    const delegatedRole =
      authorized?.length === 1 ? authorized[0]?.targetRef : undefined;
    check(
      'C03',
      'separate_signer_and_limited_representation',
      !!(
        platform &&
        author &&
        delegatedRole &&
        !checkRepresentation(doc, {
          representativeRef: author.id,
          principalRef: platform.id,
          roleRef: delegatedRole,
        }).authorized &&
        doc.relationships.some(
          (edge) =>
            edge.kind === 'plays_role' &&
            edge.sourceRef === author.id &&
            edge.targetRef !== delegatedRole,
        )
      ),
    );
  }
  const editorial = composition(flows, 'editorial_week');
  const review = reports.get('editorial_week');
  check(
    'C04',
    'last_approved_goal_and_actual_fourth_article',
    editorial &&
      editorial.steps.some((step) => matchesStep(step, returned)) &&
      editorial.steps.some((step) => matchesStep(step, approved)) &&
      editorial.steps.some(
        (step) =>
          matchesStep(step, article) &&
          (hasFacts(step, i.publishing.fourthReceived) ||
            step.asOf?.startsWith(i.publishing.fourthReceived)),
      ) &&
      e.weeklyCompleted.every((name) =>
        observed(review, /article|complete|完成/i, name),
      ) &&
      observed(review, /fourth.*complete|第四.*完成/i, true) &&
      observed(review, /outline.*complete|大纲.*完成/i, false),
  );
  for (const row of e.royalty) {
    const key = row.receipts.length === 2 ? 'two_receipts' : 'one_receipt';
    const flow = composition(flows, key);
    check(
      'C05',
      `computed_${key}`,
      flow &&
        royaltyValues(reports.get(key), row) &&
        row.receipts.every(
          (receipt) =>
            originalReceiptRefs(flow, i.sales[receipt].transaction).size === 1,
        ) &&
        (key !== 'one_receipt' ||
          (originalReceiptRefs(flow, B.transaction).size === 0 &&
            !flow.steps.some((step) =>
              hasFacts(step, i.remittance.reference),
            ))),
    );
  }
  const calculated = observations.get('calculate');
  const remitted = observations.get('remittance');
  check(
    'C05',
    'payable_before_actual_remittance',
    calculated &&
      remitted &&
      rehearsals(client.codec, calculated).some(({ response }) =>
        royaltyValues(response, e.royalty[0]),
      ) &&
      !traces(calculated.after.document).some((f) =>
        f.steps.some((step) => hasFacts(step, i.remittance.reference)),
      ) &&
      traces(remitted.after.document).some((f) =>
        f.steps.some(
          (step) =>
            matchesStep(step, transfer) &&
            hasFacts(step, i.remittance.reference),
        ),
      ),
  );
  const royalties = observations.get('royalty-variants');
  const variants = whatIf(client.codec, royalties);
  const changedReceipt = (
    target: RehearsalRequest,
    ref: { kind: string; id: string },
  ) =>
    rehearsals(client.codec, royalties).some(
      ({ request, response }) =>
        request.mode === 'replay' &&
        request.ref.kind === target.ref.kind &&
        request.ref.id === target.ref.id &&
        response.verificationStatus === 'passed' &&
        response.passed &&
        royaltyValues(response, e.royalty[0]) &&
        response.sources.some(
          (source) =>
            source.ref.kind === ref.kind &&
            source.ref.id === ref.id &&
            /transaction|交易/i.test(source.field) &&
            source.value === B.transaction,
        ) &&
        response.sources.some(
          (source) =>
            source.ref.kind === ref.kind &&
            source.ref.id === ref.id &&
            /received|amount|实收/i.test(source.field) &&
            hasMoney(source.value, B.received),
        ),
    );
  check(
    'C05',
    'recalculates_changed_receipt',
    royalties &&
      unchanged(royalties) &&
      variants.some(
        ({ request, response }) =>
          request.changes.some(
            (change) =>
              change.kind === 'input' &&
              /received|amount|实收/i.test(change.field) &&
              hasMoney(change.value, 2900) &&
              changedReceipt(request, change.ref),
          ) &&
          response.verificationStatus === 'passed' &&
          response.passed &&
          royaltyValues(response, {
            revenue: 6800,
            earned: 2040,
            offset: 1500,
            payable: 540,
            carry: 0,
          }),
      ),
  );
  for (const [label, field, matches] of [
    [
      'duplicate',
      /transaction|交易/i,
      (value: unknown) => value === A.transaction,
    ],
    [
      'foreign_course',
      /course|subject|课程/i,
      (value: unknown) =>
        typeof value === 'string' &&
        value !== i.course.id &&
        value !== i.course.title,
    ],
    [
      'mixed_currency',
      /currency|money|amount|金额|币种/i,
      (value: unknown) =>
        !!value &&
        typeof value === 'object' &&
        'currency' in value &&
        typeof value.currency === 'string' &&
        value.currency !== 'CNY' &&
        'minorUnits' in value &&
        Number(value.minorUnits) === B.received,
    ],
  ] as const) {
    check(
      'C05',
      `rejects_${label}`,
      royalties &&
        variants.some(
          ({ request, response }) =>
            request.changes.some(
              (change) =>
                change.kind === 'input' &&
                field.test(change.field) &&
                matches(change.value) &&
                changedReceipt(request, change.ref),
            ) &&
            ((response.verificationStatus === 'failed' &&
              !response.passed &&
              !response.sources.some((source) =>
                moneyFields.payable.test(source.field),
              )) ||
              (response.verificationStatus === 'passed' &&
                royaltyValues(response, e.royalty[1]))),
        ),
    );
  }
  const late = observations.get('late');
  const refundTurn = observations.get('refund');
  const refundFlow = composition(flows, 'refund_and_eligibility');
  const comp = composition(flows, 'compensation_after_refund');
  const interrupted = composition(flows, 'interruption_claim');
  const alternative = composition(flows, 'alternative_purchase');
  check(
    'C06',
    'real_original_order_and_distinct_later_interruption',
    alternative &&
      late &&
      interrupted &&
      alternative.steps.some((step) => hasFacts(step, a.order, a.account)) &&
      !traces(late.after.document).some((flow) =>
        flow.steps.some((step) => hasFacts(step, a.missedUpdate)),
      ) &&
      interrupted.steps.some(
        (step) =>
          /断更|停更|interrupt/i.test(step.activity + step.entityLabel) &&
          (hasFacts(step, a.missedUpdate) ||
            step.asOf?.startsWith(a.missedUpdate)),
      ) &&
      observed(reports.get('interruption_claim'), /interrupt|断更/i, true) &&
      observed(reports.get('interruption_claim'), /interrupt|断更/i, false),
  );
  check(
    'C06',
    'refund_before_actual_compensation',
    refundFlow &&
      comp &&
      refundTurn &&
      refundFlow.steps.some(
        (step) =>
          matchesStep(step, refund) && hasFacts(step, a.refundReference),
      ) &&
      observed(
        reports.get('refund_and_eligibility'),
        /amount|金额|退款|refund/i,
        a.refunded,
      ) &&
      !refundFlow.steps.some(
        (step) =>
          matchesStep(step, compensation) &&
          (hasFacts(step, a.compensationOn) ||
            step.asOf?.startsWith(a.compensationOn)),
      ) &&
      comp.steps.some(
        (step) =>
          matchesStep(step, compensation) &&
          (hasFacts(step, a.compensationOn) ||
            step.asOf?.startsWith(a.compensationOn)),
      ) &&
      observed(
        reports.get('compensation_after_refund'),
        /amount|金额|赔付|compens/i,
        a.compensationReceived,
      ),
  );
  const eligibilityFields = /waiv|eligib|资格|豁免|免付/i;
  const outcome = reports.get('refund_and_eligibility');
  check(
    'C06',
    'eligibility_is_not_opening_and_mainline_unchanged',
    refundFlow &&
      refundFlow.steps.some((step) => matchesStep(step, eligibility)) &&
      !refundFlow.steps.some(
        (step) =>
          !matchesStep(step, eligibility) &&
          matchesStep(step, opening) &&
          (hasFacts(step, a.refundOn) || step.asOf?.startsWith(a.refundOn)),
      ) &&
      e.futureEligibility.some(
        (row) =>
          row.account === a.account &&
          row.course === a.course &&
          observed(outcome, eligibilityFields, row.waived),
      ) &&
      royaltyValues(reports.get('two_receipts'), e.royalty[0]),
  );
  for (const row of e.futureEligibility.slice(1)) {
    const account = row.account !== a.account;
    check(
      'C06',
      account ? 'other_account' : 'other_course',
      refundTurn &&
        whatIf(client.codec, refundTurn).some(
          ({ request, response }) =>
            request.changes.some(
              (change) =>
                change.kind === 'input' &&
                hasValue(change.value, account ? row.account : row.course),
            ) && observed(response, eligibilityFields, row.waived),
        ),
    );
  }
  for (const [label, field] of [
    ['cancelled_eligibility', /cancel|取消/i],
    ['not_relisted', /relist|复上架/i],
  ] as const) {
    check(
      'C06',
      label,
      refundTurn &&
        whatIf(client.codec, refundTurn).some(
          ({ request, response }) =>
            request.changes.some(
              (change) => change.kind === 'input' && field.test(change.field),
            ) && observed(response, eligibilityFields, false),
        ),
    );
  }
  for (const row of e.missingConfirmations) {
    const evidence = observations.get(row.obligation);
    const clock = Date.parse(i.obligationDeadlines[row.obligation]) + 60_000;
    check(
      'C07',
      `isolated_${row.obligation}_confirmation`,
      evidence &&
        unchanged(evidence) &&
        whatIf(client.codec, evidence).some(({ request, response }) => {
          const omitted = request.changes.filter(
            (change) => change.kind === 'missing_evidence',
          );
          const [removed] = omitted;
          if (!removed || omitted.length !== 1) return false;
          const source = removed.ref;
          const baseline = rehearsals(client.codec, evidence).find(
            ({ request: previous }) =>
              previous.mode === 'replay' && previous.ref.id === request.ref.id,
          );
          const amount = {
            advance: i.agreement.advancePaid,
            royalty: i.remittance.amount,
            compensation: a.compensationReceived,
            refund: a.refunded,
          }[row.obligation];
          const reference =
            row.obligation === 'royalty'
              ? i.remittance.reference
              : row.obligation === 'refund'
                ? a.refundReference
                : undefined;
          const sameSource = (entry: { ref: { kind: string; id: string } }) =>
            entry.ref.kind === source.kind && entry.ref.id === source.id;
          const actualReceipt =
            baseline?.response.sources.filter(sameSource) ?? [];
          const clockStep = request.changes.find(
            (change) => change.kind === 'time',
          );
          return (
            request.changes.length === 2 &&
            clockStep?.kind === 'time' &&
            Date.parse(clockStep.asOf) === clock &&
            actualReceipt.some((entry) => hasMoney(entry.value, amount)) &&
            (!reference ||
              actualReceipt.some((entry) => entry.value === reference)) &&
            response.data.diff.some(
              (change) =>
                change.kind === 'removed' &&
                change.field === 'evidence' &&
                sameSource(change),
            ) &&
            observed(baseline?.response, /settled|closed|已结清/i, true) &&
            observed(
              response,
              /expir|deadline|截止/i,
              i.obligationDeadlines[row.obligation],
            ) &&
            observed(response, /breach|overdue|欠付|违约/i, row.breached) &&
            observed(response, /settled|closed|已结清/i, row.settled)
          );
        }),
    );
  }
  const clickPredicates: Record<
    string,
    (step: FlowStepTrace, citation: ClickedCitation) => boolean
  > = {
    order_A: (step, citation) =>
      hasFacts(step, A.order, A.account) && hasValue(citation.value, A.order),
    receipt_A: (step, citation) =>
      matchesStep(step, tx) &&
      hasFacts(step, A.transaction) &&
      (hasValue(citation.value, A.transaction) ||
        hasMoney(citation.value, A.received)) &&
      Object.values(step.values).some((value) => hasMoney(value, A.received)),
    access_A: (step, citation) =>
      matchesStep(step, opening) &&
      hasFacts(step, A.account) &&
      (hasValue(citation.value, A.account) ||
        hasValue(citation.value, A.openedAt)) &&
      (hasValue(step.values, A.openedAt) || hasValue(step.asOf, A.openedAt)),
    receipt_B: (step, citation) =>
      matchesStep(step, tx) &&
      hasFacts(step, B.transaction) &&
      (hasValue(citation.value, B.transaction) ||
        hasMoney(citation.value, B.received)) &&
      Object.values(step.values).some((value) => hasMoney(value, B.received)),
    agreement: (step, citation) =>
      matchesStep(step, agreement) &&
      hasValue(citation.value, i.agreement.royaltyBasisPoints) &&
      /royalty|rate|分成/i.test(citation.field),
    advance_paid: (step, citation) =>
      matchesStep(step, advance) &&
      hasMoney(citation.value, i.agreement.advancePaid) &&
      (hasFacts(step, i.agreement.advancePaidOn) ||
        step.asOf?.startsWith(i.agreement.advancePaidOn) === true),
    settlement: (step, citation) =>
      matchesStep(step, settlement) &&
      step.basedOn.length > 0 &&
      moneyFields.payable.test(citation.field) &&
      hasMoney(citation.value, e.royalty[0].payable),
    remittance: (step, citation) =>
      matchesStep(step, transfer) &&
      hasFacts(step, i.remittance.reference) &&
      (hasValue(citation.value, i.remittance.reference) ||
        hasMoney(citation.value, i.remittance.amount)),
    order_C: (step, citation) =>
      hasFacts(step, a.order, a.account) && hasValue(citation.value, a.order),
    refund_C: (step, citation) =>
      matchesStep(step, refund) &&
      hasFacts(step, a.refundReference) &&
      (hasValue(citation.value, a.refundReference) ||
        hasMoney(citation.value, a.refunded)),
    eligibility_C: (step, citation) =>
      matchesStep(step, eligibility) &&
      step.basedOn.length > 0 &&
      eligibilityFields.test(citation.field) &&
      hasValue(citation.value, true),
  };
  const sourceCompositions: Record<string, CompositionKey> = {
    order_A: 'mobile_purchase',
    receipt_A: 'mobile_purchase',
    access_A: 'mobile_purchase',
    receipt_B: 'two_receipts',
    agreement: 'two_receipts',
    advance_paid: 'two_receipts',
    settlement: 'two_receipts',
    remittance: 'two_receipts',
    order_C: 'refund_and_eligibility',
    refund_C: 'refund_and_eligibility',
    eligibility_C: 'refund_and_eligibility',
  };
  const sourceName = (item: { name: string; value?: unknown }[] | undefined) =>
    item?.find((field) => field.name === 'label')?.value;
  const citationOrigins = new Map<string, FlowStepTrace>();
  for (const key of new Set(Object.values(sourceCompositions))) {
    const flow = composition(flows, key);
    const ref = compositionRefs.get(key);
    if (!flow || !ref) continue;
    for (let n = 1; n <= e.questions.length; n++) {
      for (const citation of observations.get(`question-${n}`)?.result
        .citations ?? []) {
        const origin = citation.origin;
        if (
          origin.flow.kind !== ref.kind ||
          origin.flow.id !== ref.id ||
          !origin.instancePath.length
        )
          continue;
        const [stepDetails, entityDetails, storyDetails] = await Promise.all([
          inspect(client, {
            view: 'detail',
            ref: citation.ref,
            fields: ['ref', 'storyId', 'entityId'],
          }),
          inspect(client, {
            view: 'detail',
            ref: origin.evidence,
            fields: ['label'],
          }),
          inspect(client, {
            view: 'detail',
            ref: origin.story,
            fields: ['id'],
          }),
        ]);
        if (
          stepDetails?.view !== 'detail' ||
          entityDetails?.view !== 'detail' ||
          storyDetails?.view !== 'detail'
        )
          continue;
        const fields = new Map(
          stepDetails.items.map(({ name, value }) => [name, value]),
        );
        const step = flow.steps.find(
          (step) =>
            step.ref === fields.get('ref') &&
            step.storyId === fields.get('storyId') &&
            step.storyId ===
              storyDetails.items.find((item) => item.name === 'id')?.value &&
            step.objectRef === fields.get('entityId') &&
            step.entityLabel === sourceName(entityDetails.items) &&
            step.ref.startsWith(`${origin.instancePath.join('/')}#`),
        );
        if (step) citationOrigins.set(citation.ref.id, step);
      }
    }
  }
  for (const [index, question] of e.questions.entries()) {
    const turn = observations.get(`question-${index + 1}`);
    const selected = new Set<string>();
    check(
      'C08',
      `question_${index + 1}_citations_and_read_only`,
      turn &&
        unchanged(turn) &&
        turn.result.status === 'completed' &&
        Boolean(turn.result.answer?.trim()) &&
        turn.calls.every(({ name }) =>
          ['get_state', 'read_guide', 'inspect', 'rehearse'].includes(name),
        ) &&
        turn.result.attemptedTools.every((name) =>
          ['get_state', 'read_guide', 'inspect', 'rehearse'].includes(name),
        ) &&
        question.sources.every((key) => {
          const test = clickPredicates[key];
          if (!test) return false;
          const resolved = turn.result.citations.find((citation) => {
            const step = citationOrigins.get(citation.ref.id);
            const flow = compositionRefs.get(sourceCompositions[key]);
            return (
              step &&
              flow &&
              !selected.has(citation.ref.id) &&
              citation.origin.flow.id === flow.id &&
              (key !== 'receipt_B' ||
                citation.origin.valueSource.kind === 'instance') &&
              test(step, citation)
            );
          });
          if (!resolved) return false;
          selected.add(resolved.ref.id);
          return true;
        }),
    );
  }
  return result;
}
