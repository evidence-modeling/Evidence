import { slugifyIdentifier } from '@evidence/model-core/planning';

export const deriveModelId = (label: string, now = Date.now()): string => {
  const slug = slugifyIdentifier(label);
  if (!slug) return `model-${now.toString(36)}`;
  return /^[a-z]/.test(slug) ? slug : `model-${slug}`;
};
