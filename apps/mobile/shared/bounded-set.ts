/** Inserts `value` and evicts insertion-order-oldest entries above `cap`. */
export function addBoundedSet<T>(set: Set<T>, value: T, cap = 128): void {
  set.add(value);
  if (set.size <= cap) return;
  const oldest = set.values().next().value;
  if (oldest !== undefined) set.delete(oldest);
}
