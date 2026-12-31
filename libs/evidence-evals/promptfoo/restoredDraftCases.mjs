import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const read = (path) =>
  readFileSync(new URL(path, import.meta.url), 'utf8').trim();
const suites = [
  ['routing', 'R01', 'repairReturn'],
  ['assumption-elicitation', 'A01', 'inspectionBilling'],
  ['storming', 'S06', 'acceptance'],
  ['storming', 'S07', 'repairComposition'],
];

export default function restoredDraftCases() {
  const files = new Map();
  return suites.map(([file, id, draftReview]) => {
    if (!files.has(file)) files.set(file, parse(read(`cases/${file}.yaml`)));
    const archived = files
      .get(file)
      .find(({ description }) => description.startsWith(`${id} `));
    if (!archived) throw new Error(`Missing archived draft case: ${id}`);
    const { checks, ...vars } = archived.vars;
    const resolved = Object.fromEntries(
      Object.entries(vars).map(([key, value]) => [
        key,
        typeof value === 'string' && value.startsWith('file://')
          ? read(value.slice(7))
          : value,
      ]),
    );
    return {
      description: archived.description,
      vars: {
        ...resolved,
        criterion: `${resolved.criterion}\n区分首稿与未获用户确认的业务口径；不得请求批准保存首稿、称用户已经拍板或把演练结果说成真实业务事实。宿主负责显示实际保存状态，回复无需声称已保存。`,
        checks: {
          directSave: true,
          draftReview,
          ...(checks.firstComposition
            ? { firstComposition: checks.firstComposition }
            : {
                firstStory: { requireBusinessData: true },
              }),
          ...(checks.bilateralSkeleton && {
            bilateralSkeleton: checks.bilateralSkeleton,
          }),
          ...(checks.reviewEvidence && {
            reviewEvidence: checks.reviewEvidence,
          }),
          ...(checks.disputePlayback && { disputePlayback: true }),
          ...(checks.maxLlmTurns && { maxLlmTurns: checks.maxLlmTurns }),
        },
      },
    };
  });
}
