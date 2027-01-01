import { slugifyIdentifier } from '@evidence/model-core/planning';

export const uniqueId = (
  prefix: string,
  label: string,
  taken: Set<string>,
  fallback?: string,
): string => {
  const slug = slugifyIdentifier(label);
  const base =
    slug.length === 0
      ? `${prefix}.${fallback ?? `n${taken.size + 1}`}`
      : `${prefix}.${/^[a-z]/.test(slug) ? slug : `n-${slug}`}`;

  if (!taken.has(base)) {
    taken.add(base);
    return base;
  }

  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) {
    suffix += 1;
  }

  const id = `${base}-${suffix}`;
  taken.add(id);
  return id;
};
