import type { DigitStyle } from '../api/api-types';
import type { Locale } from '../theme/preferences.service';

const ARABIC_INDIC = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];

/** Rewrites the Western digits of `text` in the user's digit style (SPEC §14); other characters stay. */
export function toDigits(text: string, style: DigitStyle): string {
  if (style !== 'ArabicIndic') {
    return text;
  }
  return text.replace(/[0-9]/g, (d) => ARABIC_INDIC[Number(d)]);
}

/** Arabic-Indic back to Western digits, for parsing what a user typed. */
export function toWesternDigits(text: string): string {
  return text.replace(/[٠-٩]/g, (d) => String(ARABIC_INDIC.indexOf(d))).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function intlLocale(locale: Locale): string {
  return locale === 'ar' ? 'ar-EG' : 'en-US';
}

function numberingSystem(style: DigitStyle): string {
  return style === 'ArabicIndic' ? 'arab' : 'latn';
}

const numberFormats = new Map<string, Intl.NumberFormat>();

export function formatNumber(
  value: number | null | undefined,
  locale: Locale,
  style: DigitStyle,
  options: Intl.NumberFormatOptions = {},
): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return '';
  }
  const key = `${locale}|${style}|${JSON.stringify(options)}`;
  let format = numberFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(intlLocale(locale), { numberingSystem: numberingSystem(style), ...options });
    numberFormats.set(key, format);
  }
  return format.format(value);
}

const CURRENCY_SYMBOLS: Record<string, { ar: string; en: string }> = {
  EGP: { ar: 'ج.م', en: 'EGP' },
  SAR: { ar: 'ر.س', en: 'SAR' },
  USD: { ar: '$', en: 'USD' },
};

/** DESIGN §4.3: «1,250.00 ج.م» in Arabic, "EGP 1,250.00" in English. */
export function formatMoney(amount: number | null | undefined, currency: string, locale: Locale, style: DigitStyle, fractionDigits = 2): string {
  if (amount === null || amount === undefined) {
    return '';
  }
  const number = formatNumber(amount, locale, style, { minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits });
  const symbol = CURRENCY_SYMBOLS[currency]?.[locale] ?? currency;
  return locale === 'ar' ? `${number} ${symbol}` : `${symbol} ${number}`;
}

export type DateStyle = 'date' | 'datetime' | 'time' | 'month';

const DATE_OPTIONS: Record<DateStyle, Intl.DateTimeFormatOptions> = {
  date: { year: 'numeric', month: 'short', day: 'numeric' },
  datetime: { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' },
  time: { hour: 'numeric', minute: '2-digit' },
  month: { year: 'numeric', month: 'long' },
};

/** Gregorian dates in the user's language and digits. */
export function formatDate(value: string | Date | null | undefined, locale: Locale, style: DigitStyle, dateStyle: DateStyle = 'date'): string {
  if (!value) {
    return '';
  }
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return new Intl.DateTimeFormat(intlLocale(locale), {
    ...DATE_OPTIONS[dateStyle],
    calendar: 'gregory',
    numberingSystem: numberingSystem(style),
  }).format(date);
}

/** "3 minutes ago" / «منذ ٣ دقائق», for session lists and timelines. */
export function formatRelative(value: string | Date | null | undefined, locale: Locale, style: DigitStyle, now = Date.now()): string {
  if (!value) {
    return '';
  }
  const date = typeof value === 'string' ? new Date(value) : value;
  const seconds = Math.round((date.getTime() - now) / 1000);
  const format = new Intl.RelativeTimeFormat(intlLocale(locale), { numeric: 'auto', numberingSystem: numberingSystem(style) } as Intl.RelativeTimeFormatOptions);
  const abs = Math.abs(seconds);
  if (abs < 60) return format.format(Math.round(seconds), 'second');
  if (abs < 3600) return format.format(Math.round(seconds / 60), 'minute');
  if (abs < 86400) return format.format(Math.round(seconds / 3600), 'hour');
  if (abs < 86400 * 30) return format.format(Math.round(seconds / 86400), 'day');
  return formatDate(date, locale, style);
}
