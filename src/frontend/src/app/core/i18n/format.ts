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

/** ISO 4217 minor units of the currencies whose decimals are not 2; the API's list adds the rest. */
const CURRENCY_DECIMALS = new Map<string, number>([
  ['KWD', 3],
  ['BHD', 3],
  ['OMR', 3],
  ['JOD', 3],
  ['IQD', 3],
  ['LYD', 3],
  ['TND', 3],
  ['JPY', 0],
  ['KRW', 0],
]);

/** The decimals a currency's amounts show and round to (2 unless the currency says otherwise). */
export function currencyDecimals(currency: string | null | undefined): number {
  return (currency ? CURRENCY_DECIMALS.get(currency.toUpperCase()) : undefined) ?? 2;
}

/** Records the decimals of the tenant's currencies (`GET /api/accounting/currencies`, see shared/lookups). */
export function registerCurrencyDecimals(currencies: readonly { code: string; decimals: number }[]): void {
  for (const c of currencies) {
    if (c.code && Number.isInteger(c.decimals) && c.decimals >= 0 && c.decimals <= 6) CURRENCY_DECIMALS.set(c.code.toUpperCase(), c.decimals);
  }
}

/**
 * Rounds half away from zero to `decimals` (the way amounts and taxes are rounded for display);
 * exact for decimal inputs such as 1.005 → 1.01, which plain `Math.round(x * 100) / 100` gets wrong.
 */
export function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return value;
  const abs = Math.abs(value);
  const text = String(abs);
  const rounded = text.includes('e') ? Math.round(abs * 10 ** decimals) / 10 ** decimals : Number(`${Math.round(Number(`${text}e${decimals}`))}e-${decimals}`);
  return value < 0 ? -rounded : rounded;
}

/** DESIGN §4.3: «1,250.00 ج.م» in Arabic, "EGP 1,250.00" in English, with the currency's decimals. */
export function formatMoney(amount: number | null | undefined, currency: string, locale: Locale, style: DigitStyle, fractionDigits = currencyDecimals(currency)): string {
  if (amount === null || amount === undefined) {
    return '';
  }
  const number = formatNumber(amount, locale, style, { minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits });
  const symbol = CURRENCY_SYMBOLS[currency]?.[locale] ?? currency;
  return locale === 'ar' ? `${number} ${symbol}` : `${symbol} ${number}`;
}

/** An amount without the currency (grid cells, line totals): `1,250.00`, with the currency's decimals. */
export function formatAmount(amount: number | null | undefined, currency: string | null | undefined, locale: Locale, style: DigitStyle): string {
  const digits = currencyDecimals(currency);
  return formatNumber(amount, locale, style, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/**
 * A quantity (stored with up to 6 decimals, PHASES §3.3): no trailing zeros — `12`, `2.5`,
 * `0.125` — and at most `maxDecimals` (a unit's own decimals, or 6).
 */
export function formatQuantity(value: number | null | undefined, locale: Locale, style: DigitStyle, maxDecimals = 6): string {
  return formatNumber(value, locale, style, { minimumFractionDigits: 0, maximumFractionDigits: Math.min(Math.max(maxDecimals, 0), 6) });
}

/** An exchange rate (stored with up to 8 decimals): `48.75`, `0.02051282`. No grouping. */
export function formatRate(value: number | null | undefined, locale: Locale, style: DigitStyle): string {
  return formatNumber(value, locale, style, { minimumFractionDigits: 0, maximumFractionDigits: 8, useGrouping: false });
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
