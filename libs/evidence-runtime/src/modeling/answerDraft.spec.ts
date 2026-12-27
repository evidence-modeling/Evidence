import { describe, expect, it } from 'vitest';
import { createAnswerDraft } from './answerDraft.js';

const citation = '9df42423-cef4-4112-8e01-0a794885ae97';

it('projects only the top-level answer through more than 1000 one-character chunks', () => {
  const draft = createAnswerDraft();
  const opening = '能核对到的业务事实。'.repeat(150);
  const expected = `${opening}订单`;
  const raw = JSON.stringify({
    details: [{ answer: '不显示的嵌套文本', secret: [true, -1.25e-9, null] }],
    note: '{"answer":"不显示的文本样例"}',
    answer: `${opening}订单{{${citation}}}及金额{{calc:total}}已核对。标识${citation}不显示。`,
    calculations: { total: { operands: [citation] } },
    citations: [citation],
    unresolved: ['不显示的其它字段'],
  });
  let snapshot = '';
  for (let at = 0; at < raw.length; at++) {
    snapshot = draft.push(raw[at]);
    expect(expected.startsWith(snapshot)).toBe(true);
    if (at > opening.length + 200)
      expect(snapshot.startsWith(opening)).toBe(true);
  }
  expect(snapshot).toBe(expected);
  expect(draft.push('')).toBe(expected);
});

it('decodes split JSON escapes, escaped keys, and raw or escaped surrogate pairs', () => {
  const draft = createAnswerDraft();
  expect(draft.push(String.raw`{"ans\u00`)).toBe('');
  expect(draft.push(String.raw`77er":"\u653`)).toBe('');
  expect(draft.push(String.raw`6\uD83D`)).toBe('收');
  expect(draft.push(String.raw`\uDE`)).toBe('收');
  expect(draft.push('03\ud83d')).toBe('收😃');
  expect(draft.push('\ude03\\')).toBe('收😃😃');
  expect(draft.push(String.raw`n\"到账\"\/\\完"}`)).toBe('收😃😃\n"到账"/\\完');
});

it('holds the rest of the sentence instead of splicing out an unverified value', () => {
  const draft = createAnswerDraft();
  expect(draft.push('{"answer":"读数为\\u007b')).toBe('读数为');
  expect(draft.push('{calc:result}}，不是零。"}')).toBe('读数为');
});

it('holds identifiers and technical blocks before any part becomes visible', () => {
  const draft = createAnswerDraft();
  expect(draft.push('{"answer":"核对开始')).toBe('核对开始');
  for (const chunk of [
    citation.slice(0, 9),
    citation.slice(9, 19),
    citation.slice(19),
    'src_',
    'ca1ab310_2',
    '[{',
    String.raw`\"answer\":\"技术 JSON }`,
    String.raw`\"}]`,
    '`',
    'call_secret',
    '`',
    String.raw`\n`,
    '```json',
    '\\n{\\"secret\\":\\"```\\"}\\n机密片段\\n',
    '```',
    String.raw`\n`,
    'SHA2',
    `56:${'a'.repeat(64)}`,
  ]) {
    const snapshot = draft.push(chunk);
    expect(['核对开始', '核对开始\n']).toContain(snapshot);
  }
  expect(draft.push('核对结束"}')).toBe('核对开始\n核对结束');
});

it('keeps business text and short numeric values but hides bare IDs, including after a label', () => {
  const draft = createAnswerDraft();
  expect(draft.push('{"answer":"Received 105.50 CNY (confirmed).')).toBe(
    'Received 105.50 CNY (confirmed).',
  );
  expect(draft.push(' Reference-')).toBe(
    'Received 105.50 CNY (confirmed). Reference-',
  );
  expect(draft.push(citation)).toBe(
    'Received 105.50 CNY (confirmed). Reference-',
  );
  expect(draft.push('。”"}')).toBe(
    'Received 105.50 CNY (confirmed). Reference-。”',
  );
});

it('does not stream an answer from inside an array, another object, or unknown fields', () => {
  const draft = createAnswerDraft();
  expect(
    draft.push(
      '{"outer":{"answer":"嵌套伪答复"},"inner":[{"answer":"数组伪答复"}]}',
    ),
  ).toBe('');
  draft.reset();
  expect(draft.push('[{"answer":"不是对象答复"}]')).toBe('');
  draft.reset();
  expect(
    draft.push('{"answerable":"前缀相同的字段","answer":"正式正文"}'),
  ).toBe('正式正文');
});

describe('fail-closed drafts', () => {
  it.each([
    '前导叙述 {"answer":"正文"}',
    '```json\n{"answer":"正文"}\n```',
    '{"answer":42}',
    '{"answer":["正文"]}',
    '{"answer":{"answer":"正文"}}',
    '{answer:"正文"}',
    '{"answer":"正文\n"}',
    String.raw`{"answer":"正文\uD800"}`,
    String.raw`{"answer":"正文\uDC00"}`,
  ])('rejects %s without displaying text from the same chunk', (raw) => {
    const draft = createAnswerDraft();
    expect(draft.push(raw)).toBe('');
    expect(draft.push('{"answer":"不能恢复"}')).toBe('');
  });

  it.each([
    ['bad escape', String.raw`\q`],
    ['bad Unicode escape', String.raw`\u12x`],
    ['unclosed slot in a closed answer', '{{draft"}'],
    ['mismatched bracket in a technical block', '[}'],
    ['duplicate answer key', '","answer"'],
    ['duplicate escaped answer key', String.raw`","\u0061nswer"`],
    ['missing comma', '" "citations":[]'],
    ['trailing comma', '",}'],
    ['malformed number', '","other":01'],
    ['invalid exponent', '","other":1e+}'],
    ['malformed literal', '","other":truf'],
    ['trailing narration', '"}正文之外'],
  ])('retracts a prior draft on %s', (_name, badSuffix) => {
    const draft = createAnswerDraft();
    expect(draft.push('{"answer":"先看到的正文')).toBe('先看到的正文');
    expect(draft.push(badSuffix)).toBe('');
    expect(draft.push('"}')).toBe('');
  });

  it('enforces limits on transport size, decoded answer length, and nesting', () => {
    const draft = createAnswerDraft();
    expect(draft.push('{"answer":"正文","other":"')).toBe('正文');
    expect(draft.push('x'.repeat(32768))).toBe('');
    draft.reset();
    const answer = '字'.repeat(16000);
    expect(draft.push(`{"answer":"${answer}`)).toBe(answer);
    expect(draft.push('字')).toBe('');
    draft.reset();
    expect(draft.push('{"answer":"正文","other":')).toBe('正文');
    expect(draft.push('['.repeat(64))).toBe('');
  });
});

it('isolates assistant messages, including complete, malformed and interrupted messages', () => {
  const draft = createAnswerDraft();
  expect(draft.push('{"answer":"第一条"}')).toBe('第一条');
  expect(draft.push('{"answer":"没有分隔的第二条"}')).toBe('');
  draft.reset();
  expect(draft.push('{"answer":"第二条{{未完成的引用')).toBe('第二条');
  draft.reset();
  expect(draft.push('')).toBe('');
  expect(draft.push('{"answer":"第三条"}')).toBe('第三条');
  draft.reset();
  expect(draft.push('{"answer":"第三条"}')).toBe('第三条');
});
