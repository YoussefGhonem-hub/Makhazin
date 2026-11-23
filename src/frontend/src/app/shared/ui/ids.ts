let nextId = 0;

/** A page-unique id for ARIA relationships (`aria-controls`, `aria-labelledby`). */
export function uniqueId(prefix: string): string {
  return `${prefix}-${++nextId}`;
}
