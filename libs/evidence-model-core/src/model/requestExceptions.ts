import { compileCelExpression } from '@evidence/cel';
import {
  ParseError,
  resolveCelReference,
  walkCelAst,
  type ASTNode,
  type CelScope,
} from '@evidence/cel/ast';
import {
  isEvidenceEntity,
  isFulfillmentRequest,
  timeAttributeOf,
  type RuleAST,
} from '@evidence/schema';
import { quantitativeKeyDataKind } from '../keyData/quantitativeKeyData.js';
import { extractRuleAttributeAccesses } from '../validation/traceability.js';
import type { DomainGraph, FulfillmentPair } from './graph.js';

type Field = { entityRef: string; attribute: string };
type Condition = 'amount' | 'quantity' | 'acceptance';
export interface RequestException {
  kind: Condition | 'deadline' | 'unfulfilled' | 'breach' | 'trigger';
  fields: readonly Field[];
  ruleId?: string;
}

const fieldKind = (graph: DomainGraph, field: Field) => {
  const attribute = graph.attribute(field.entityRef, field.attribute);
  if (!attribute || attribute.timeRole) return;
  if (attribute.valueType === 'money') return 'amount';
  const kind = quantitativeKeyDataKind(attribute);
  if (kind === 'amount' || kind === 'quantity') return kind;
  if (
    attribute.valueType === 'bool' ||
    /验收|合格|质量|拒收|accept|quality|reject|pass/i.test(
      `${attribute.name} ${attribute.label}`,
    )
  )
    return 'acceptance';
  return;
};

function fieldOf(
  rule: RuleAST,
  node: ASTNode,
  scope: CelScope,
): Field | undefined {
  if (
    node.op === 'call' &&
    (node.args[0] === 'int' || node.args[0] === 'dyn') &&
    node.args[1][0]
  )
    return fieldOf(rule, node.args[1][0], scope);
  const ref = resolveCelReference(node, scope);
  const binding = ref && rule.bindings[ref.root];
  const attribute = ref?.members[0]?.name;
  if (binding && 'ref' in binding && attribute)
    return { entityRef: binding.ref, attribute };
  return;
}

function decisionAst(rule: RuleAST) {
  try {
    return compileCelExpression(rule.expression).expr.ast;
  } catch (error) {
    if (error instanceof ParseError) return;
    throw error;
  }
}

// Only a comparison against the agreed amount/quantity constrains a single
// receipt. A positive amount, a collection binding or an installment sum does not.
function completionConditions(graph: DomainGraph, pair: FulfillmentPair) {
  const conditions = new Map<
    string,
    {
      ruleId: string;
      kind: Condition;
      fields: [Field] | [Field, Field];
      label: string;
    }
  >();
  for (const rule of pair.completionRules) {
    const ast = decisionAst(rule);
    if (!ast) continue;
    const isResult = (field: Field) =>
      pair.confirmations.some(({ id }) => id === field.entityRef) ||
      (rule.trigger?.subjectRef === field.entityRef &&
        pair.confirmationRoles.some(({ id }) =>
          graph
            .outgoing(field.entityRef)
            .some(
              (edge) => edge.kind === 'plays_role' && edge.targetRef === id,
            ),
        ));
    const record = (kind: Condition, field: Field, expected?: Field) => {
      const attribute = graph.attribute(field.entityRef, field.attribute);
      if (!attribute) return;
      conditions.set(`${field.entityRef}:${field.attribute}`, {
        ruleId: rule.id,
        label: attribute.label,
        kind,
        fields: expected ? [field, expected] : [field],
      });
    };
    walkCelAst(ast, (node, scope) => {
      if (node.op === '.' || node.op === '[]') {
        const field = fieldOf(rule, node, scope);
        if (
          field &&
          isResult(field) &&
          fieldKind(graph, field) === 'acceptance'
        )
          record('acceptance', field);
        return;
      }
      if (node.op !== '==' && node.op !== '>=' && node.op !== '<=') return;
      const left = fieldOf(rule, node.args[0], scope);
      const right = fieldOf(rule, node.args[1], scope);
      if (!left || !right) return;
      const [actual, expected] = isResult(left) ? [left, right] : [right, left];
      if (
        !isResult(actual) ||
        expected.entityRef !== pair.request.id ||
        (actual === left ? node.op === '<=' : node.op === '>=')
      )
        return;
      const kind = fieldKind(graph, actual);
      if (
        (kind === 'amount' || kind === 'quantity') &&
        fieldKind(graph, expected) === kind
      )
        record(kind, actual, expected);
    });
  }
  return conditions;
}

/** One decision per applicable condition. An outcome for another rule is not coverage. */
export function requestExceptions(graph: DomainGraph, pair: FulfillmentPair) {
  const { request, breachRules } = pair;
  const compensation = graph
    .outgoing(request.id)
    .some(
      (edge) =>
        edge.kind === 'references' &&
        edge.flowKind === 'breach_compensation' &&
        isFulfillmentRequest(graph.getEntity(edge.targetRef)),
    );
  const code = compensation ? 'unhedged_breach_chain' : 'dead_end_request';
  const outcomes = graph.breachOutcomesOf(request.id);
  const expirations = graph.automaticExpirationsOf(request.id);
  const escalated = graph
    .incoming(request.id)
    .some(
      (edge) =>
        edge.kind === 'references' &&
        edge.flowKind === 'escalation' &&
        !edge.terminalRemedyKind &&
        isEvidenceEntity(graph.getEntity(edge.sourceRef)),
    );
  const ambiguous = outcomes.length > 1 && breachRules.length > 1;
  const implicitExpiry = expirations.some(({ edge }) => !edge.breachRuleRef);
  const terminal =
    escalated ||
    outcomes.some(
      ({ kind, edge }) =>
        kind === 'terminal_escalation' &&
        !edge.breachRuleRef &&
        !breachRules.length,
    );
  const checks: {
    code: 'unhedged_breach_chain' | 'dead_end_request' | 'missing_breach_rule';
    ref: string;
    missing: boolean;
    exception: RequestException;
    question: string;
  }[] = [];
  const deadline = timeAttributeOf(request, 'deadline');
  const due = breachRules.filter(
    (rule) => rule.trigger?.event === 'on_deadline',
  );
  const dueFields = deadline
    ? [{ entityRef: request.id, attribute: deadline.name }]
    : [];
  const subject = `「${request.label}」`;
  const missingTrigger = outcomes.some(({ edge }) =>
    edge.breachRuleRef
      ? !breachRules.some(({ id }) => id === edge.breachRuleRef)
      : ambiguous ||
        (!breachRules.length && edge.flowKind === 'breach_compensation'),
  );
  if (missingTrigger) {
    checks.push({
      code: 'missing_breach_rule',
      ref: request.id,
      missing: true,
      exception: { kind: 'trigger', fields: dueFields },
      question: `${subject}在什么条件下启动已约定的处置？`,
    });
  }
  if (!due.length) {
    checks.push({
      code,
      ref: request.id,
      missing:
        !terminal &&
        !implicitExpiry &&
        !(missingTrigger && !breachRules.length),
      exception: {
        kind: deadline ? 'deadline' : 'unfulfilled',
        fields: dueFields,
      },
      question: deadline
        ? `${subject}超过约定期限仍未履行时，双方如何处理？`
        : `${subject}未履行或无法履行时，双方如何处理？`,
    });
  }
  const conditions = completionConditions(graph, pair);
  for (const rule of breachRules) {
    const onDeadline = rule.trigger?.event === 'on_deadline';
    // A literal false on_deadline decision keeps this request open. Absence
    // of a rule (or a note saying "continue") is not such a decision.
    const ast = decisionAst(rule);
    if (ast?.op === 'value' && ast.args === false) continue;
    const fields = extractRuleAttributeAccesses(rule).accesses;
    // The opposite inequality (e.g. a refund for overpayment) must not
    // discharge the question about an underpayment on the same two fields.
    if (ast)
      walkCelAst(ast, (node, scope) => {
        if (node.op === '.' || node.op === '[]') {
          const field = fieldOf(rule, node, scope);
          if (!field) return;
          const key = `${field.entityRef}:${field.attribute}`;
          if (conditions.get(key)?.kind === 'acceptance')
            conditions.delete(key);
          return;
        }
        if (node.op !== '<' && node.op !== '>' && node.op !== '!=') return;
        const left = fieldOf(rule, node.args[0], scope);
        const right = fieldOf(rule, node.args[1], scope);
        if (!left || !right) return;
        const [actual, expected] =
          left.entityRef === request.id ? [right, left] : [left, right];
        if (
          (actual === left ? node.op === '>' : node.op === '<') ||
          expected.entityRef !== request.id
        )
          return;
        const key = `${actual.entityRef}:${actual.attribute}`;
        if (conditions.get(key)?.fields[1]?.attribute === expected.attribute)
          conditions.delete(key);
      });
    const covered =
      escalated ||
      outcomes.some(({ edge }) =>
        edge.breachRuleRef ? edge.breachRuleRef === rule.id : !ambiguous,
      ) ||
      (onDeadline &&
        (implicitExpiry ||
          expirations.some(({ edge }) => edge.breachRuleRef === rule.id)));
    checks.push({
      code,
      ref:
        onDeadline && due.length === 1
          ? request.id
          : `${request.id}:rule:${rule.id}`,
      missing: !covered,
      exception: {
        kind: onDeadline ? 'deadline' : 'breach',
        fields: onDeadline ? [...dueFields, ...fields] : fields,
        ruleId: rule.id,
      },
      question: `${subject}出现「${rule.label}」时，双方如何处理？`,
    });
  }
  for (const exception of conditions.values()) {
    const field = exception.fields[0];
    const { label } = exception;
    const condition =
      exception.kind === 'acceptance'
        ? `验收未通过（${label}）`
        : `${exception.kind === 'amount' ? '金额' : '数量'}不足或与约定不符（${label}）`;
    checks.push({
      code,
      ref: `${request.id}:${exception.kind}:${field.entityRef}:${field.attribute}`,
      missing: !terminal,
      exception,
      question: `${subject}的${condition}时，双方如何处理？`,
    });
  }
  return checks;
}
