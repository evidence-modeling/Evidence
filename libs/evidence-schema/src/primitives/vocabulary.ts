export const vocabularyIds = <Entries extends Record<string, unknown>>(
  entries: Entries,
): readonly (keyof Entries & string)[] =>
  Object.keys(entries) as readonly (keyof Entries & string)[];

export const vocabularyLabels = <Id extends string>(
  entries: Record<Id, { readonly label: string }>,
): Record<Id, string> =>
  Object.fromEntries(
    Object.entries(entries as Record<string, { readonly label: string }>).map(
      ([id, entry]) => [id, entry.label],
    ),
  ) as Record<Id, string>;

export const isVocabularyId = <Id extends string>(
  entries: Record<Id, unknown>,
  value: unknown,
): value is Id => typeof value === 'string' && Object.hasOwn(entries, value);

export const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

export function groupDefinedBy<T, K>(
  items: Iterable<T>,
  keyOf: (item: T) => K | undefined,
): Map<K, T[]> {
  const groups = Map.groupBy(items, keyOf);
  groups.delete(undefined);
  return groups as Map<K, T[]>;
}
