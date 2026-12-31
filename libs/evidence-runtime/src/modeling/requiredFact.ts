import { selectDiscovery } from '@evidence/model-core';

export function selectRequiredFact(
  questions: readonly string[],
  editId: string,
) {
  return selectDiscovery(
    questions.map((question) => ({
      id: question,
      fingerprint: editId,
      action: 'ask' as const,
      impact: 'required' as const,
      reason: '缺少完成本次修改所需的业务事实。',
      evidenceRefs: [editId],
      target: question,
    })),
  )?.target;
}
