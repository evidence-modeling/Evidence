import assert from 'node:assert/strict';

const readTools = ['get_state', 'inspect', 'read_guide', 'rehearse'];
const fieldNames = [
  'values.quantity',
  'values.unit_price_minor',
  'values.total_amount_minor',
];
const formatYuan = new Intl.NumberFormat('en-CN', {
  style: 'currency',
  currency: 'CNY',
});

export function answerQuestion(prompt, toolResults, tools, requests) {
  const input = JSON.parse(prompt);
  const hypothetical = input.question === '如果买 5 件，总价是多少？';
  assert(hypothetical || input.question === '这些字段来自哪里？');
  assert.equal(input.state.mode, 'R');
  assert.equal(Object.hasOwn(input.state, 'budget'), false);
  assert.equal(typeof input.state.guideVersion, 'string');
  assert.deepEqual(tools.toSorted(), readTools);
  assert(input.state.selection);
  if (!toolResults.length) {
    requests.push({
      hypothetical,
      readOnly: true,
      prior: Object.hasOwn(input, 'previous'),
    });
    return {
      tool: {
        name: 'inspect',
        arguments: {
          view: 'sources',
          ref: input.state.selection,
          fields: fieldNames,
        },
      },
    };
  }
  const sourceResult = JSON.parse(toolResults[0]);
  assert.equal(sourceResult.status, 'ok');
  const { items } = sourceResult.data;
  const [quantity, unit, total] = fieldNames.map((field) =>
    items.find((item) => item.field === field),
  );
  assert(quantity?.citation && unit?.citation && total?.citation);
  if (hypothetical && toolResults.length === 1) {
    return {
      tool: {
        name: 'rehearse',
        arguments: {
          mode: 'what_if',
          base: sourceResult.base,
          ref: quantity.origin.step,
          changes: [
            { kind: 'input', ref: quantity.ref, field: 'quantity', value: 5 },
          ],
        },
      },
    };
  }
  const minor = (value) =>
    typeof value === 'number' ? value : value?.minorUnits;
  let answer;
  if (hypothetical) {
    const result = JSON.parse(toolResults[1]);
    assert.equal(result.mode, 'what_if');
    assert.equal(result.passed, true);
    const change = result.data.diff.find((item) => item.field === total.field);
    assert(Number.isSafeInteger(minor(change?.after)));
    answer = `假设单价不变，实际推演总价为 ${formatYuan.format(minor(change.after) / 100)}；正式签约数量还是 {{${quantity.citation}}} 件。`;
  } else {
    assert(
      Number.isSafeInteger(quantity.value) &&
        Number.isSafeInteger(minor(unit.value)) &&
        Number.isSafeInteger(minor(total.value)),
    );
    answer = `签约凭证记录 {{${quantity.citation}}} 件，单价 ${formatYuan.format(minor(unit.value) / 100)}，核算总价 ${formatYuan.format(minor(total.value) / 100)}。`;
  }
  return {
    text: JSON.stringify({
      answer,
      citations: [quantity.citation, unit.citation, total.citation],
      unresolved: [],
    }),
  };
}
