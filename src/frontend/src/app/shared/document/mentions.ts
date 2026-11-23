/** A person picked from the @-suggestions while writing a comment. */
export interface PickedMention {
  id: string;
  name: string;
}

/**
 * The text typed after an `@` right before the caret (letters in any script, digits, `.`, `_`, `-`,
 * and single spaces between words), or null when the caret is not in a mention.
 * `"Hi @sa"` with the caret at the end → `{ query: 'sa', start: 3 }`.
 */
export function mentionQuery(text: string, caret: number): { query: string; start: number } | null {
  const before = text.slice(0, caret);
  const match = /(^|\s)@([\p{L}\p{N}._-]+(?: [\p{L}\p{N}._-]+)?)?$/u.exec(before);
  if (!match) return null;
  const query = match[2] ?? '';
  if (query.length > 40) return null;
  return { query, start: before.length - query.length - 1 };
}

/** The text with `@query` (from `start` to the caret) replaced by `@Name `; and the new caret. */
export function insertMention(text: string, start: number, caret: number, name: string): { text: string; caret: number } {
  const inserted = `@${name} `;
  return { text: text.slice(0, start) + inserted + text.slice(caret), caret: start + inserted.length };
}

/** The ids of the picked people whose `@Name` is still in the text (each once). */
export function mentionedIds(text: string, picked: readonly PickedMention[]): string[] {
  const ids = new Set<string>();
  for (const person of picked) {
    if (text.includes(`@${person.name}`)) ids.add(person.id);
  }
  return [...ids];
}

/** Splits a comment into plain text and `@Name` parts, for highlighting the names it mentions. */
export function splitMentions(text: string, names: readonly string[]): { text: string; mention: boolean }[] {
  const sorted = [...new Set(names.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!sorted.length) return [{ text, mention: false }];
  const escaped = sorted.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const parts: { text: string; mention: boolean }[] = [];
  const re = new RegExp(`@(?:${escaped.join('|')})`, 'gu');
  let last = 0;
  for (const match of text.matchAll(re)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index), mention: false });
    parts.push({ text: match[0], mention: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), mention: false });
  return parts;
}
