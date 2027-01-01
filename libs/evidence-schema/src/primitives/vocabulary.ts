import { z } from 'zod';

export function defineVocabulary<
  const Entries extends Record<string, { readonly label: string }>,
>(entries: Entries) {
  type Id = keyof Entries & string;
  const ids = Object.keys(entries) as Id[];
  const schema = z.enum(ids);
  const labels = Object.fromEntries(
    ids.map((id) => [id, entries[id].label]),
  ) as { readonly [K in Id]: Entries[K]['label'] };

  return {
    entries,
    ids: ids as readonly Id[],
    labels,
    schema,
    is: (value: unknown): value is Id =>
      typeof value === 'string' && Object.hasOwn(schema.enum, value),
  } as const;
}
