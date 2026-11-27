import type { PermissionResourceDto } from '../../../core/api/api-types';

/** A role's grants in the matrix: what it allows and what it explicitly denies. */
export interface MatrixSelection {
  allows: Set<string>;
  denies: Set<string>;
}

type Resource = Pick<PermissionResourceDto, 'key' | 'actions'>;

function split(key: string): [string, string] {
  const index = key.lastIndexOf('.');
  return [key.slice(0, index), key.slice(index + 1)];
}

/**
 * Ticks or clears one allow. Any action needs View: ticking one turns View on (when the screen has
 * it), clearing View clears the row. A denied cell cannot be allowed (the deny wins anyway).
 */
export function toggleAllow(selection: MatrixSelection, resources: readonly Resource[], key: string, on: boolean): MatrixSelection {
  if (on && selection.denies.has(key)) return selection;
  const allows = new Set(selection.allows);
  if (on) allows.add(key);
  else allows.delete(key);
  const [resource, action] = split(key);
  const view = `${resource}.view`;
  if (on && action !== 'view' && resources.find((r) => r.key === resource)?.actions.map((a) => a.toLowerCase()).includes('view') && !selection.denies.has(view)) {
    allows.add(view);
  }
  if (!on && action === 'view') {
    for (const k of [...allows]) if (k.startsWith(`${resource}.`)) allows.delete(k);
  }
  return { allows, denies: selection.denies };
}

/** Marks or clears one explicit deny. A deny drops the same allow (the backend keeps only the deny). */
export function toggleDeny(selection: MatrixSelection, key: string, on: boolean): MatrixSelection {
  const denies = new Set(selection.denies);
  let allows = selection.allows;
  if (on) {
    denies.add(key);
    if (allows.has(key)) {
      allows = new Set(allows);
      allows.delete(key);
    }
  } else {
    denies.delete(key);
  }
  return { allows, denies };
}

/** The row toggle: every action of the screen, allowed (skipping denied cells) or denied. */
export function toggleRow(selection: MatrixSelection, row: Resource, mode: 'allow' | 'deny', on: boolean): MatrixSelection {
  const keys = row.actions.map((a) => `${row.key}.${a.toLowerCase()}`);
  if (mode === 'allow') {
    const allows = new Set(selection.allows);
    for (const key of keys) {
      if (on && !selection.denies.has(key)) allows.add(key);
      else allows.delete(key);
    }
    return { allows, denies: selection.denies };
  }
  let next = selection;
  for (const key of keys) next = toggleDeny(next, key, on);
  return next;
}

/** How many keys differ between two sets (the SaveBar's change count). */
export function setChanges(before: ReadonlySet<string>, after: ReadonlySet<string>): number {
  let changes = 0;
  for (const key of after) if (!before.has(key)) changes++;
  for (const key of before) if (!after.has(key)) changes++;
  return changes;
}
