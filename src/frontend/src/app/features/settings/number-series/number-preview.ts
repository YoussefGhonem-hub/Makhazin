/**
 * Number series patterns (backend: core/Application/Numbering.cs). A pattern is text with tokens;
 * `{SEQ}` is required and is the counter, padded with zeros to `padding` digits.
 */
export const NUMBER_TOKENS = ['{PREFIX}', '{YYYY}', '{YY}', '{MM}', '{SEQ}', '{COMPANY}', '{BRANCH}', '{DEVICE}'] as const;

export interface PreviewContext {
  prefix: string;
  padding: number;
  /** The document date the number is for. */
  date: Date;
  /** The counter value (1 for the first document of a series or of a year when it resets yearly). */
  sequence: number;
  companyCode?: string | null;
  branchCode?: string | null;
  deviceCode?: string | null;
}

/** The number a pattern gives, exactly as the server builds it. */
export function previewNumber(pattern: string, context: PreviewContext): string {
  const year = context.date.getFullYear();
  const padding = Math.min(Math.max(Math.trunc(context.padding) || 1, 1), 12);
  return pattern
    .trim()
    .replaceAll('{PREFIX}', context.prefix.trim())
    .replaceAll('{COMPANY}', context.companyCode ?? '')
    .replaceAll('{BRANCH}', context.branchCode ?? '')
    .replaceAll('{DEVICE}', context.deviceCode?.trim() ?? '')
    .replaceAll('{YYYY}', String(year).padStart(4, '0'))
    .replaceAll('{YY}', String(year % 100).padStart(2, '0'))
    .replaceAll('{MM}', String(context.date.getMonth() + 1).padStart(2, '0'))
    .replaceAll('{SEQ}', String(context.sequence).padStart(padding, '0'));
}

/** What is wrong with a pattern: `PATTERN_NEEDS_SEQ` (the server's code) and unknown `{TOKENS}`. */
export function patternProblems(pattern: string): { code: string; token?: string }[] {
  const problems: { code: string; token?: string }[] = [];
  if (!pattern.includes('{SEQ}')) problems.push({ code: 'PATTERN_NEEDS_SEQ' });
  for (const match of pattern.matchAll(/\{[^}]*\}/g)) {
    if (!(NUMBER_TOKENS as readonly string[]).includes(match[0])) problems.push({ code: 'UNKNOWN_TOKEN', token: match[0] });
  }
  return problems;
}
