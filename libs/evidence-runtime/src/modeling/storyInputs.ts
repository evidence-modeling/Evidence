import { storyExecutionIndex } from '@evidence/model-core';
import type {
  PlanDiagnostic,
  StoryInputField,
} from '@evidence/model-core/change-plan';
import type { DomainModelDocument } from '@evidence/schema';

type StoryStep = Omit<NonNullable<PlanDiagnostic['storyInput']>, 'field'>;

/** Only an explicitly simulated, newly authored step can use a new example. */
export function describeMissingStoryInput(
  before: DomainModelDocument,
  kind: 'clock' | 'input' | 'observation',
  step?: StoryStep,
  field?: StoryInputField,
) {
  const subject = step
    ? `「${step.title}」的「${step.activity}」步骤`
    : '这一步';
  const sample =
    step?.simulation === true &&
    (kind === 'clock' || field !== undefined) &&
    !storyExecutionIndex(before)
      .issueStories.find(({ id }) => id === step.storyId)
      ?.steps.some(({ id }) => id === step.stepId);
  const selector = field?.name.replace(/_([a-z])/g, (_, letter: string) =>
    letter.toUpperCase(),
  );
  if (sample) {
    const location = selector ? `values.${selector}` : 'asOf';
    const value = kind === 'observation' ? '服务输出样本' : '演练样本';
    const instruction =
      field?.timeRole === 'deadline'
        ? '使用带时区且晚于该凭证开始时点的时间字符串'
        : kind === 'clock' || field?.valueType === 'timestamp'
          ? '使用带时区、与步骤先后顺序一致的时间字符串'
          : '值应符合该字段的类型';
    return {
      sample,
      message: `${subject}缺少${value}。请在该步的 EML 中补充 ${location}，${instruction}。该值仅用于模拟演练，不代表实际记录或约定。`,
    };
  }
  // When the declaration's label is just its key, turn it into display words.
  const label =
    field?.label && field.label !== selector && field.label !== field.name
      ? field.label
      : field &&
        field.name.charAt(0).toUpperCase() +
          field.name.slice(1).replaceAll('_', ' ');
  const need =
    kind === 'clock'
      ? '发生在什么时间？'
      : field?.timeRole === 'deadline'
        ? '的凭证何时到期？'
        : kind === 'observation'
          ? `实际返回的${label ? `「${label}」` : '服务结果'}是什么？`
          : `所需的${label ? `「${label}」` : '业务数据'}是什么？`;
  return { sample, message: `${subject}${need}` };
}
