import { Directive, TemplateRef, inject } from '@angular/core';
import type { IconName } from './icon/icons.generated';

/** One choice of a select, multiselect or autocomplete. */
export interface SelectOption<T = unknown> {
  value: T;
  label: string;
  /** A second line or trailing text (a code, an email). */
  hint?: string;
  icon?: IconName;
  disabled?: boolean;
  /** Options with the same group show under one heading, in order. */
  group?: string;
}

/** A custom look for each option: `<ng-template mkOption let-option>…</ng-template>`. */
@Directive({ selector: 'ng-template[mkOption]' })
export class MkOptionTemplate<T = unknown> {
  readonly template = inject<TemplateRef<{ $implicit: SelectOption<T>; selected: boolean }>>(TemplateRef);

  /** Types `let-option` in templates. */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  static ngTemplateContextGuard<T>(dir: MkOptionTemplate<T>, ctx: unknown): ctx is { $implicit: SelectOption<T>; selected: boolean } {
    return true;
  }
}

/**
 * A custom look for the chosen option in a closed select (codes before names, an LTR code):
 * `<ng-template mkSelected let-option>…</ng-template>`.
 */
@Directive({ selector: 'ng-template[mkSelected]' })
export class MkSelectedTemplate<T = unknown> {
  readonly template = inject<TemplateRef<{ $implicit: SelectOption<T> }>>(TemplateRef);

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  static ngTemplateContextGuard<T>(dir: MkSelectedTemplate<T>, ctx: unknown): ctx is { $implicit: SelectOption<T> } {
    return true;
  }
}

/** The next enabled index from `from` going `delta` steps (clamped, not wrapping). */
export function moveIndex(options: readonly SelectOption[], from: number, delta: number): number {
  if (!options.length) return -1;
  if (from < 0 || from >= options.length) return firstEnabled(options, delta > 0 ? 'first' : 'last');
  const step = Math.sign(delta);
  let index = from;
  let best = from;
  let remaining = Math.abs(delta);
  while (remaining > 0) {
    index += step;
    if (index < 0 || index >= options.length) break;
    if (!options[index].disabled) {
      best = index;
      remaining--;
    }
  }
  return best;
}

export function firstEnabled(options: readonly SelectOption[], end: 'first' | 'last'): number {
  if (end === 'first') return options.findIndex((o) => !o.disabled);
  for (let i = options.length - 1; i >= 0; i--) if (!options[i].disabled) return i;
  return -1;
}

/** Case- and accent-insensitive match, Arabic letter forms folded (أ إ آ → ا, ة → ه, ى → ي). */
export function normalizeSearch(text: string): string {
  return text
    .toLocaleLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ًͯ-ٰٟ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();
}

export function matchesSearch(option: SelectOption, query: string): boolean {
  if (!query) return true;
  const q = normalizeSearch(query);
  return normalizeSearch(option.label).includes(q) || (!!option.hint && normalizeSearch(option.hint).includes(q));
}
