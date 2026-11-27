import type { DimensionValueDto } from '../../../core/api/api-accounting.types';

/** A dimension value with its depth in the tree. */
export type DimensionRow = DimensionValueDto & { depth: number };

/** The values as a tree walked in code order; a value whose parent is not in the list is a root. */
export function dimensionRows(values: readonly DimensionValueDto[]): DimensionRow[] {
  const ids = new Set(values.map((v) => v.id));
  const sorted = [...values].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  const rows: DimensionRow[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    for (const value of sorted) {
      const key = value.parentId && ids.has(value.parentId) ? value.parentId : null;
      if (key !== parent || seen.has(value.id)) continue;
      seen.add(value.id);
      rows.push({ ...value, depth });
      walk(value.id, depth + 1);
    }
  };
  walk(null, 0);
  // Values in a loop (not reachable from a root) still show.
  for (const value of sorted) if (!seen.has(value.id)) rows.push({ ...value, depth: 0 });
  return rows;
}

/** The values a value can sit under: not itself, nor anything under it. */
export function possibleValueParents(values: readonly DimensionValueDto[], id: string | null): DimensionValueDto[] {
  const own = new Set<string>(id ? [id] : []);
  for (let grown = true; grown; ) {
    grown = false;
    for (const value of values) {
      if (value.parentId && own.has(value.parentId) && !own.has(value.id)) {
        own.add(value.id);
        grown = true;
      }
    }
  }
  return values.filter((v) => !own.has(v.id) && v.isActive);
}
