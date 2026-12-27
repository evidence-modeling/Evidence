export function rehearsalPrompt(
  flowId: string,
  fromStep: number,
  toStep: number,
): string {
  const range =
    fromStep === toStep ? `${fromStep}` : `${fromStep} 至 ${toStep}`;
  return `请读取业务流 ${JSON.stringify(flowId)}，为第 ${range} 步补齐自洽的模拟演练数据。核对前置凭证与现有规则，按故事顺序补齐 ISO 演练时点（asOf）、必填 values 和相应旁白，保留已有有效数据，并标注为模拟演练样本。`;
}
