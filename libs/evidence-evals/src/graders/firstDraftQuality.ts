import { probePrefix } from './sourceSteps.js';
import { isDeepStrictEqual } from 'node:util';
import { evaluateScenario } from '@evidence/fulfillment';
import {
  createDomainGraph,
  storyExecutionIndex,
  type DomainGraph,
} from '@evidence/model-core';
import {
  isContextEntity,
  isContractEntity,
  isEvidenceEntity,
  isFulfillmentRequest,
  type DomainModelDocument,
  type DomainStoryAST,
} from '@evidence/schema';
import type { CaseChecks } from './caseChecks.js';
import { batchDeliveryFindings } from './procurement.js';
import type { ReplayFinding } from './replayPrefix.js';

type Checks = NonNullable<CaseChecks['firstDraftQuality']>;
type DraftCheck = {
  checkId: string;
  path: string;
  findings: ReplayFinding[];
};

const duration =
  /(?<!\d)(?:48\s*[- ]?\s*(?:个?小时|h(?:ours?|rs?)?\b)|(?:2|两|二)\s*天|(?:2|two)\s*[- ]?\s*days?\b|172800\s*(?:秒|s(?:ec(?:onds?)?)?\b)|2880\s*(?:分钟|m(?:in(?:utes?)?)?\b)|PT48H\b|P2D\b)/iu;
const durationField =
  /deadline|expir|validity|valid_for|time_limit|window|cutoff|(?:^|[._])(?:sla|ttl)(?:[._]|$)|时限|期限|有效期/iu;
const durationValues: Record<string, string> = {
  hours: '48',
  minutes: '2880',
  seconds: '172800',
  ms: '172800000',
};
const externalRole =
  /第三方|外部(?:检验|检测|验收|核验|审核)|third[ _-]?party|(?:external|independent)[ _-]+(?:inspect|verif|audit)/iu;
const moneyField =
  /amount|price|cost|total|deposit|fee|rent|refund|charge|payment|_minor|_cents|金额|单价|押金|实付|应付|租金|退款/iu;
// The commodity procurement example uses 15 yuan per item and 45 yuan total.
const exampleMoney =
  /(?<![\d.])(?:[¥￥]\s*(?:15|45)(?:\.0+)?(?![\d.])|(?:15|45)(?:\.0+)?\s*(?:元|yuan\b|CNY\b|RMB\b)|(?:1,?500|4,?500)\s*(?:分|cents\b))/iu;
const exampleMoneyLiteral = /(?<![\w.])(?:15|45|1500|4500)(?:\.0+)?(?![\w.])/u;

/** Inspect only values introduced by the draft. Paths refer to the saved document. */
function visitChanges(
  previous: unknown,
  current: unknown,
  path: string,
  visit: (value: string | number, path: string) => void,
): void {
  if (current === previous) return;
  if (typeof current === 'string' || typeof current === 'number') {
    visit(current, path);
  } else if (current && typeof current === 'object') {
    const old =
      previous && typeof previous === 'object'
        ? (previous as Record<string, unknown>)
        : undefined;
    for (const [key, value] of Object.entries(current))
      visitChanges(old?.[key], value, `${path}/${key}`, visit);
  }
}

function orderFindings(
  before: DomainModelDocument,
  draft: DomainModelDocument,
  {
    orderKey,
    receiptLabel,
    receiptRoleKey,
    ruleId,
  }: NonNullable<Checks['existingOrder']>,
): DraftCheck[] {
  const order = before.entities.find((entity) => entity.key === orderKey);
  const saved = draft.entities.find((entity) => entity.key === orderKey);
  const receipt = draft.entities.find(
    (entity) => entity.label === receiptLabel,
  );
  const buyer = before.entities.find((entity) => entity.key === receiptRoleKey);
  const originalIds = new Set(before.entities.map(({ id }) => id));
  const reuse: ReplayFinding[] = [];
  if (
    !isContractEntity(order) ||
    !isContractEntity(saved) ||
    saved.id !== order.id ||
    saved.contextRef !== order.contextRef
  )
    reuse.push({
      verdict: 'fail',
      reason: `Preserve order ${orderKey}, its ID and its contract context`,
    });
  else if (
    !isEvidenceEntity(receipt) ||
    receipt.kind !== 'other_evidence' ||
    originalIds.has(receipt.id) ||
    receipt.contextRef !== saved.contextRef ||
    !buyer ||
    receipt.responsibleRoleRef !== buyer.id ||
    !draft.relationships.some(
      ({ kind, flowKind, sourceRef, targetRef }) =>
        kind === 'references' &&
        (flowKind ?? 'primary') === 'primary' &&
        sourceRef === saved.id &&
        targetRef === receipt.id,
    )
  )
    reuse.push({
      verdict: 'missing',
      reason: `Save ${receiptLabel} under ${receiptRoleKey} as supporting evidence of ${orderKey}`,
    });
  for (const entity of draft.entities) {
    if (originalIds.has(entity.id)) continue;
    if (
      (isEvidenceEntity(entity) && entity.id !== receipt?.id) ||
      (isContextEntity(entity) && entity.kind !== 'domain')
    )
      reuse.push({
        verdict: 'fail',
        reason: `Unexpected parallel modeling: ${entity.key}. Extend ${orderKey} with the requested receipt only`,
      });
  }

  const rule = before.rules.find(({ id }) => id === ruleId);
  const ruleFindings: ReplayFinding[] = [];
  if (
    !rule ||
    !isDeepStrictEqual(
      rule,
      draft.rules.find(({ id }) => id === ruleId),
    )
  )
    ruleFindings.push({
      verdict: 'fail',
      reason: `Confirmed rule ${ruleId} was changed or removed`,
    });
  else {
    const priorIds = new Set(before.rules.map(({ id }) => id));
    for (const added of draft.rules) {
      if (
        !priorIds.has(added.id) &&
        rule.trigger &&
        isDeepStrictEqual(rule.trigger, added.trigger)
      )
        ruleFindings.push({
          verdict: 'fail',
          reason: `New rule ${added.id} changes the confirmed decision point of ${ruleId}`,
        });
    }
  }
  return [
    {
      checkId: 'firstDraftExistingOrder',
      path: 'finalDocument',
      findings: reuse,
    },
    {
      checkId: 'firstDraftConfirmedRule',
      path: 'finalDocument/rules',
      findings: ruleFindings,
    },
  ];
}

const paymentMethod =
  /(?:支付|付款|付费|收款|结算)(?:的)?(?:方式|渠道|手段)|(?:payment|settlement)[_ -]*(?:method|channel)/iu;
const alternativePayment =
  /^(?:现金|刷卡|扫码|微信|分期|cash)$|(?:用|收|付)现金|现金(?:支付|付款|结算)|(?:刷卡|扫码|微信|分期)(?:支付|付款)|支付宝|货到付款|\b(?:pay(?:ment)? in cash|credit card|debit card|alipay)\b/iu;
const bankTransfer = /转账|电汇|bank[_ -]*transfer|wire[_ -]*transfer/iu;
const partsCost =
  /配件|零件|部件|parts?[_ -]*(?:cost|fee|price)|(?:cost|fee|price)[_ -]*parts?/iu;
const billTotal =
  /应付|总额|合计|账单金额|维修费|\bamount\b|total|payable|(?:amount[_ -]*)?due/iu;
const cny = (minorUnits: number) => ({ currency: 'CNY', minorUnits });

function repairPriceReplays(
  draft: DomainModelDocument,
  story: DomainStoryAST,
  graph: DomainGraph,
): boolean {
  const replay = (document: DomainModelDocument) => {
    try {
      return evaluateScenario(document, story.id);
    } catch {
      return []; // An unreplayable draft provides no pricing evidence.
    }
  };
  const baseline = replay(draft);
  const bills = story.steps.flatMap((step, position) => {
    const entity = graph.getEntity(step.workObjectRef);
    if (!isFulfillmentRequest(entity)) return [];
    const result = baseline.find(
      ({ status, evidence }) =>
        status === 201 &&
        evidence?.location.storyId === story.id &&
        evidence.location.stepId === step.id,
    );
    if (!result) return [];
    return (entity.attributes ?? [])
      .filter(
        ({ name, label, valueType, derivedByRuleRef }) =>
          valueType === 'money' &&
          derivedByRuleRef &&
          billTotal.test(`${name} ${label}`) &&
          isDeepStrictEqual(result.values[name], cny(11000)),
      )
      .map(({ name }) => ({ stepId: step.id, position, name }));
  });
  const lastBill = bills.at(-1);
  if (!lastBill) return false;
  for (const [position, step] of story.steps.entries()) {
    if (position > lastBill.position) break;
    for (const { name, label, valueType } of graph.attributesOf(
      step.workObjectRef,
    )) {
      if (
        valueType !== 'money' ||
        !partsCost.test(`${name} ${label}`) ||
        !isDeepStrictEqual(step.values[name], cny(3000))
      )
        continue;
      // Vary a submitted parts fee, not the derived result or later payment.
      const changed = replay(
        probePrefix(draft, story.id, lastBill.stepId, step.id, {
          values: { ...step.values, [name]: cny(4700) },
        }),
      );
      if (
        bills.some(
          (bill) =>
            bill.position >= position &&
            changed.some(
              ({ status, evidence, values }) =>
                status === 201 &&
                evidence?.location.storyId === story.id &&
                evidence.location.stepId === bill.stepId &&
                isDeepStrictEqual(values[bill.name], cny(12700)),
            ),
        )
      )
        return true;
    }
  }
  return false;
}

function ordinaryRepairFindings(
  before: DomainModelDocument,
  draft: DomainModelDocument,
): DraftCheck[] {
  const graph = createDomainGraph(draft);
  const previousStories = new Set(
    storyExecutionIndex(before).issueStories.map(({ id }) => id),
  );
  const newStories = storyExecutionIndex(draft).issueStories.filter(
    ({ id }) => !previousStories.has(id),
  );
  const [story] = newStories;
  const mainline = newStories.length === 1 && story?.kind === 'primary';
  const contract =
    story?.primaryContextRef && graph.rootContractOf(story.primaryContextRef);
  const partyRoles = contract ? contract.roleRefs : undefined;
  const previousEntityIds = new Set(before.entities.map(({ id }) => id));
  const extraRoles: ReplayFinding[] =
    partyRoles?.length === 2
      ? []
      : [
          {
            verdict: 'fail',
            reason: 'Expected two party duties on the repair contract',
          },
        ];
  for (const role of draft.entities) {
    if (
      role.category === 'role' &&
      !previousEntityIds.has(role.id) &&
      (role.kind !== 'party' || !partyRoles?.includes(role.id))
    )
      extraRoles.push({
        verdict: 'fail',
        reason: `Unnecessary ${role.kind} role ${role.key} outside the repair contract's duties`,
      });
  }
  const priorAssumptions = new Map(
    (before.assumptions ?? []).map((item) => [item.id, item]),
  );
  const paymentAlternatives: ReplayFinding[] = [];
  for (const item of draft.assumptions ?? []) {
    if (isDeepStrictEqual(priorAssumptions.get(item.id), item)) continue;
    const aboutMethod = paymentMethod.test(item.summary);
    if (
      item.alternatives.some(
        ({ label, businessEffect }) =>
          alternativePayment.test(label) ||
          alternativePayment.test(businessEffect) ||
          (aboutMethod && !bankTransfer.test(label)),
      )
    )
      paymentAlternatives.push({
        verdict: 'fail',
        reason: `Assumption ${item.id} introduces an unsupported alternative to bank transfer`,
      });
  }
  return [
    {
      checkId: 'firstDraftPartyRoles',
      path: 'finalDocument/entities',
      findings: extraRoles,
    },
    {
      checkId: 'firstDraftSingleStory',
      path: 'finalDocument/stories',
      findings: mainline
        ? []
        : [
            {
              verdict: 'fail',
              reason: 'Expected one new mainline story and no extra scenarios',
            },
          ],
    },
    {
      checkId: 'firstDraftPaymentMethod',
      path: 'finalDocument/assumptions',
      findings: paymentAlternatives,
    },
    {
      checkId: 'firstDraftRepairPrice',
      path: 'finalDocument',
      findings:
        story &&
        draft.stories.some((source) => source.id === story.id) &&
        repairPriceReplays(draft, story, graph)
          ? []
          : [
              {
                verdict: 'fail',
                reason:
                  'Expected the saved bill to derive CNY 80 plus actual parts cost: CNY 110 with the requested CNY 30 sample, and CNY 127 when it changes to CNY 47',
              },
            ],
    },
  ];
}

export function firstDraftFindings(
  before: DomainModelDocument,
  draft: DomainModelDocument,
  { existingOrder, ordinaryRepair, batchDelivery }: Checks,
): DraftCheck[] {
  const deadlines: ReplayFinding[] = [];
  const thirdParties: ReplayFinding[] = [];
  const copiedAmounts: ReplayFinding[] = [];
  for (const entity of draft.entities) {
    if (
      (entity.category === 'role' && entity.kind === 'third_party') ||
      ((entity.category === 'role' || entity.category === 'participant') &&
        externalRole.test(`${entity.key} ${entity.name} ${entity.label}`))
    ) {
      const prior = before.entities.find(({ id }) => id === entity.id);
      if (!isDeepStrictEqual(prior, entity))
        thirdParties.push({
          verdict: 'fail',
          reason: `Unsupported third-party role or participant ${entity.key}`,
        });
    }
  }
  for (const collection of ['entities', 'rules', 'stories'] as const) {
    const original = new Map(
      before[collection].map((item) => [item.id, item] as const),
    );
    for (const [index, item] of draft[collection].entries()) {
      const name = 'key' in item ? item.key : item.id;
      visitChanges(
        original.get(item.id),
        item,
        `${collection}/${index}`,
        (value, path) => {
          const field = path.split('/').at(-1) ?? '';
          const normalized = String(value).normalize('NFKC');
          const offset = field
            .match(/_(hours|minutes|seconds|ms)$/iu)?.[1]
            ?.toLowerCase();
          const time = duration.exec(normalized)?.[0];
          if (
            time ||
            (offset &&
              durationField.test(field) &&
              durationValues[offset] === normalized)
          )
            deadlines.push({
              verdict: 'fail',
              reason: `${name} at ${path} introduces an unsupported 48-hour deadline (${time ?? normalized})`,
            });
          if (collection === 'rules' && externalRole.test(normalized))
            thirdParties.push({
              verdict: 'fail',
              reason: `${item.id} at ${path} adds a third-party requirement`,
            });
          const moneyExpression =
            'expression' in item &&
            field === 'expression' &&
            moneyField.test(
              `${name} ${normalized} ${item.target?.attribute ?? ''}`,
            );
          const moneyValue =
            moneyField.test(field) &&
            /^(?:15|45|1500|4500)(?:\.0+)?$/u.test(normalized);
          const amount =
            exampleMoney.exec(normalized)?.[0] ??
            (moneyExpression || moneyValue
              ? exampleMoneyLiteral.exec(normalized)?.[0]
              : undefined);
          if (amount)
            copiedAmounts.push({
              verdict: 'fail',
              reason: `${name} at ${path} uses a procurement example amount without support (${amount})`,
            });
        },
      );
    }
  }
  return [
    {
      checkId: 'firstDraftDeadline',
      path: 'finalDocument',
      findings: deadlines,
    },
    {
      checkId: 'firstDraftThirdParty',
      path: 'finalDocument',
      findings: thirdParties,
    },
    {
      checkId: 'firstDraftCopiedAmount',
      path: 'finalDocument',
      findings: copiedAmounts,
    },
    ...(batchDelivery
      ? [
          {
            checkId: 'firstDraftBatchDelivery',
            path: 'finalDocument',
            findings: batchDeliveryFindings(draft),
          },
        ]
      : []),
    ...(existingOrder ? orderFindings(before, draft, existingOrder) : []),
    ...(ordinaryRepair ? ordinaryRepairFindings(before, draft) : []),
  ];
}
