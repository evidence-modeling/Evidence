const negation =
  /(?:(?:不(?:再|用|做|走|要|需(?:要)?|必|允许|接受|涉及|提供|采用|支持|进行|通过|存在|含|设|考虑|包括)?|无需|无须|没有|取消(?:了)?|免去|禁止|拒绝|跳过|省略|免|非|无|排除|去掉)(?:另(?:外|行)|单独|先|事先|前置|预先|额外)?(?:使用|设置|建立|创建|收取|发出|提交|签发|出具|开具|进行|发起|做|走|提供|发布|任何)?|\b(?:no|without|not|skip|never|exclude|don't|doesn't|do not)(?:\s+(?:need|require|use|issue|submit|collect|a|an|any|the|to))*)\s*[“"'「《]?\s*$/iu;
const deniedAfter =
  /^[ \t]*[”"'」》]?[ \t]*(?:不(?:需要(?:了)?|适用|使用|采用|用(?:了)?|收取|签发|出具|开具)|(?:已经?)?取消|免除|省略|(?:is |are )?not (?:needed|required|used|applicable))(?=[ \t]*(?:$|\p{P}))/iu;

/** A denial immediately qualifying this mention, not another clause. */
export function isDeniedBusinessMention(
  text: string,
  start: number,
  end: number,
) {
  return (
    negation.test(
      text
        .slice(Math.max(0, start - 48), start)
        .split(/\r?\n/u)
        .at(-1)!,
    ) || deniedAfter.test(text.slice(end, end + 24))
  );
}

/** Prefer the longest alias. Only English needs word boundaries. */
export function compileSignal<T extends { terms: readonly string[] }>(
  entry: T,
) {
  const alternatives = entry.terms
    .toSorted((a, b) => b.length - a.length)
    .map((term) => {
      const literal = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return /^[a-z]/i.test(term) ? `\\b${literal}\\b` : literal;
    });
  const expression = new RegExp(alternatives.join('|'), 'gi');
  return {
    entry,
    match(
      text: string,
      accept?: (phrase: string, start: number, end: number) => boolean,
    ) {
      const positive = new Map<string, string>();
      const negative = new Set<string>();
      for (const hit of text.matchAll(expression)) {
        const phrase = hit[0];
        const start = hit.index;
        const end = start + phrase.length;
        if (accept && !accept(phrase, start, end)) continue;
        const key = phrase.toLowerCase();
        if (isDeniedBusinessMention(text, start, end)) negative.add(key);
        else if (!positive.has(key)) positive.set(key, phrase);
      }
      return {
        evidence: [...positive.values()],
        denied: negative.size > 0,
        negative,
      };
    },
  };
}
