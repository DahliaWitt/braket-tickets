/**
 * Splits model-selected spec paths into those found in the spec inventory and
 * the rest. Model output is untrusted (the diff it reads can steer it), so a
 * path is used only on an exact match with an inventory entry.
 */
export function partitionSelectedSpecs(
  selected: readonly string[],
  inventory: readonly string[],
): {valid: string[]; rejected: string[]} {
  const known = new Set(inventory);
  const valid: string[] = [];
  const rejected: string[] = [];
  for (const spec of selected) {
    (known.has(spec) ? valid : rejected).push(spec);
  }
  return {valid, rejected};
}
