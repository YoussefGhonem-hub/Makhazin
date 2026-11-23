import { Injectable, Injector, computed, inject } from '@angular/core';
import type { DigitStyle } from '../api/api-types';
import { BranchContext } from '../session/branch-context.service';
import type { Locale } from '../theme/preferences.service';

/**
 * Hijri (Umm al-Qura) dates for display next to the Gregorian ones (SPEC §14, DESIGN: "Gregorian,
 * with Hijri display for Saudi companies"). Documents are always stored and typed in Gregorian;
 * the Hijri date is a second line, never an input.
 */
const formats = new Map<string, Intl.DateTimeFormat>();

function hijriFormat(locale: Locale, style: DigitStyle, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${style}|${JSON.stringify(options)}`;
  let format = formats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale === 'ar' ? 'ar-SA' : 'en-US', {
      ...options,
      calendar: 'islamic-umalqura',
      numberingSystem: style === 'ArabicIndic' ? 'arab' : 'latn',
    });
    formats.set(key, format);
  }
  return format;
}

/** A Date at local noon for a 'yyyy-MM-dd' string (noon keeps the day right across time zones). */
function toDate(value: string | Date): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (match) return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export type HijriStyle = 'date' | 'day' | 'month';

/**
 * «١٢ جمادى الآخرة ١٤٤٨ هـ» / "Jumada II 12, 1448 AH". `day` gives only the day number (for
 * calendar cells), `month` the month and year.
 */
export function formatHijri(value: string | Date | null | undefined, locale: Locale, style: DigitStyle, hijriStyle: HijriStyle = 'date'): string {
  if (!value) return '';
  const date = toDate(value);
  if (!date) return '';
  switch (hijriStyle) {
    case 'day':
      return hijriFormat(locale, style, { day: 'numeric' }).format(date);
    case 'month':
      return hijriFormat(locale, style, { month: 'long', year: 'numeric' }).format(date);
    default:
      return hijriFormat(locale, style, { day: 'numeric', month: 'long', year: 'numeric' }).format(date);
  }
}

/** The Hijri month (and year) a span of days covers: «جمادى الأولى – جمادى الآخرة ١٤٤٨ هـ». */
export function formatHijriSpan(first: Date, last: Date, locale: Locale, style: DigitStyle): string {
  const start = formatHijri(first, locale, style, 'month');
  const end = formatHijri(last, locale, style, 'month');
  if (start === end) return start;
  const monthOnly = (d: Date) => hijriFormat(locale, style, { month: 'long' }).format(d);
  const year = (d: Date) => hijriFormat(locale, style, { year: 'numeric' }).format(d);
  return year(first) === year(last) ? `${monthOnly(first)} – ${end}` : `${start} – ${end}`;
}

/** Whether dates show their Hijri line: on for companies in Saudi Arabia. */
@Injectable({ providedIn: 'root' })
export class CalendarSettings {
  private readonly injector = inject(Injector);

  // The branch context is read lazily, so controls that are told explicitly (`[hijri]`) do not
  // pull the session in (unit tests, public pages).
  readonly hijri = computed(() => this.injector.get(BranchContext).company()?.country === 'SA');
}
