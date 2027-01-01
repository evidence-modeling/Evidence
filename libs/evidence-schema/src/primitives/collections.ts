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
