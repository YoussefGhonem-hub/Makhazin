import type { MasterDto } from '../../../core/api/api-inventory.types';

/** A category with its depth, in tree order. */
export interface CategoryNode {
  master: MasterDto;
  depth: number;
  hasChildren: boolean;
}

/** The categories in tree order (children under their parent, by code); a category whose parent is missing comes as a root. */
export function categoryTree(list: readonly MasterDto[]): CategoryNode[] {
  const ids = new Set(list.map((c) => c.id));
  const children = new Map<string | null, MasterDto[]>();
  for (const c of list) {
    const parent = c.parentId && ids.has(c.parentId) ? c.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), c]);
  }
  const result: CategoryNode[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const c of (children.get(parent) ?? []).sort((a, b) => a.code.localeCompare(b.code))) {
      result.push({ master: c, depth, hasChildren: children.has(c.id) });
      if (depth < 20) walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  return result;
}

/** Select options of the tree, indented by depth. */
export function categoryOptions(list: readonly MasterDto[], name: (c: MasterDto) => string) {
  return categoryTree(list).map((n) => ({ value: n.master.id, label: `${'— '.repeat(n.depth)}${name(n.master)}`, hint: n.master.code, disabled: !n.master.isActive }));
}

/** The categories a category may go under: not itself, nor anything below it. */
export function parentChoices(list: readonly MasterDto[], id: string | null): MasterDto[] {
  if (!id) return [...list];
  const below = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of list) {
      if (c.parentId && below.has(c.parentId) && !below.has(c.id)) {
        below.add(c.id);
        grew = true;
      }
    }
  }
  return list.filter((c) => !below.has(c.id));
}
