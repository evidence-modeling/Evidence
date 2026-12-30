import type { CallReceipt } from '@evidence/desktop-contracts/chainDebug';

export function failureLabel(receipt: CallReceipt, prerequisite: boolean) {
  if (receipt.resultUnknown) return '结果未知';
  if (prerequisite) return '前置失败';
  return receipt.status === undefined ? '调用失败' : '断言失败';
}
