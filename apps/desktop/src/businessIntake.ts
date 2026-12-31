import type { IntakeClue } from '@evidence/desktop-contracts/discussions';

const discrepancy = /(?:对不上|不一致|差异|差额|少发|多发|不对账)/u;
const idea = /^(?:我们|我)?(?:想|打算|计划|准备|设想|拟)/u;
const explicitQuestion =
  /[？?]|(?:为什么|是什么|多少|怎么|如何|谁负责|是否|有没有|能否解释)|^(?:请)?(?:查一下|查询|核对|解释|只讨论|先讨论|总结)/u;

export function intakeClue(
  quote: string,
  origin: IntakeClue['origin'] = 'statement',
  material?: IntakeClue['material'],
): Omit<IntakeClue, 'id' | 'result'> {
  const difference = discrepancy.test(quote);
  const question = difference
    ? '最近哪一笔，双方各认为应该发多少？'
    : idea.test(quote)
      ? '你希望谁得到什么结果？'
      : '哪一笔具体经历或哪份资料可以用来核对？';
  return {
    // The immutable quote/material identity is stored alongside this question revision.
    fingerprint: 'intake:1',
    origin,
    quote,
    material,
    question,
    impact: difference
      ? '需要核对差异来自哪一笔、双方各按什么算。'
      : '需要区分口述、设想与可以核对的依据。',
    target: { kind: 'project' },
  };
}

export function nextIntakeQuestion(clue: IntakeClue, answer: string) {
  if (!discrepancy.test(clue.quote) || /不知道|不清楚|待查/u.test(answer))
    return;
  const speaker = answer.match(
    /(?:^|[，。；\n])\s*([小老][\p{Script=Han}]{1,2}|财务|销售)(?:说|认为|主张)/u,
  )?.[1];
  return speaker ? speaker + '按什么算的？' : undefined;
}

export function intakePermission(
  text: string,
  requested: 'R' | 'W',
  retainedEvidence = false,
) {
  if (requested === 'R') return 'R';
  const opening = text.trim();
  if (
    /(?:^|[。！；;，,\n])\s*(?:请\s*)?(?:(?:只讨论|只读|仅讨论)|(?:不要|别|暂不(?:要)?|先不(?:要)?)\s*(?:建模|(?:生成|起草|修改|写入|保存)\s*(?:一份|一个)?(?:首稿|初稿|第一版故事|模型|画布|EML|草稿)|(?:生成|起草|修改|写入)(?=\s*(?:[。！；;，,\n]|$))))/iu.test(
      opening,
    )
  )
    return 'R';
  const draft =
    /(?:^|[。！；;\n])\s*(?:(?:请|帮我)\s*)?(?:(?:把|根据|按)[^。！？?!]{1,80})?(?:创建|编写|生成|整理成|起草)\s*(?:一份|一个)?(?:首稿|初稿|第一版|草稿|(?:业务)?故事)(?![^。！；;\n]*[？?]|(?:吗|么|是否|要不要))/u;
  if (draft.test(opening)) return 'W';
  if (
    explicitQuestion.test(opening) ||
    (!retainedEvidence &&
      opening.length < 60 &&
      (discrepancy.test(opening) || idea.test(opening)))
  )
    return 'R';
  return 'W';
}
