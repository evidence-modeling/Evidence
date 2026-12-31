import { DOMAIN_ID_PATTERN } from '@evidence/schema';

export function storyStepInstanceId(
  ref: string,
  values: Readonly<Record<string, unknown>>,
): string {
  if (typeof values.id === 'string' && values.id.length > 0) return values.id;
  return DOMAIN_ID_PATTERN.test(ref)
    ? ref
    : `story-${Array.from(ref, (char) => char.codePointAt(0)!.toString(16)).join('-')}`;
}
