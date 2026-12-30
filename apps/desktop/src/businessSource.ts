export const sourceLimit = 65_536;

export function sourceLimitError(text: string) {
  const length = text.trim().length;
  if (length <= sourceLimit) return;
  return `正文 ${length.toLocaleString('zh-CN')} / 65,536 字符，超出 ${(length - sourceLimit).toLocaleString('zh-CN')} 个字符。请删减内容，或按业务步骤分段发送。`;
}
