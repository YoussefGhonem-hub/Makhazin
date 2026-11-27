/**
 * Decimal helpers for the till's ports of the server's pure rules (ADR 0015 §0: tender, tax, pricing,
 * scale and the ETA receipt). The server computes in .NET `decimal`; the till in doubles, so every
 * figure is rounded the way the server rounds it, at the same step:
 *
 * - {@link round} is `Math.Round(value, decimals, MidpointRounding.AwayFromZero)` ("half-up", what both
 *   tax authorities use), done on the decimal text so 1.005 → 1.01 like the server, not 1.00;
 * - {@link plain} writes a number as a decimal literal without an exponent and without trailing zeros,
 *   as `EtaReceiptJson.Number` writes a normalised `decimal` (10.50000m → "10.5").
 *
 * Values are cleaned to {@link SIGNIFICANT} significant digits first, which removes the binary noise
 * of a sum (0.1 + 0.2) while keeping every digit a money or quantity figure can carry.
 */
export const SIGNIFICANT = 15;

/** Drops binary noise: 0.30000000000000004 → 0.3. */
export function clean(value: number): number {
  if (!Number.isFinite(value) || value === 0) return value === 0 ? 0 : value;
  return Number(value.toPrecision(SIGNIFICANT));
}

/** Half away from zero at `decimals` places (0–15), like the server's `Math.Round(…, AwayFromZero)`. */
export function round(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return value;
  const v = clean(value);
  if (v === 0) return 0;
  const sign = v < 0 ? -1 : 1;
  const [digits, exponent] = Math.abs(v).toExponential(SIGNIFICANT - 1).split('e');
  // Every significant digit is at or above the rounding place: nothing to round (and `${1e21}` would be "1e+21").
  if (Number(exponent) + decimals >= SIGNIFICANT - 1) return v;
  // Shift the decimal point in the text, round once, shift back: no binary multiplication error.
  const shifted = Number(`${digits}e${Number(exponent) + decimals}`);
  const rounded = Math.round(shifted);
  const result = Number(`${rounded}e${-decimals}`);
  return result === 0 ? 0 : sign * result;
}

/** Σ values, exactly for decimal figures (each added as {@link add} does). */
export function sum(values: Iterable<number>): number {
  let total = 0;
  for (const v of values) total = add(total, v);
  return total;
}

/** The decimal places of a number's shortest text: 0.14 → 2, 1e-7 → 7, 1.5e-7 → 8, 12 → 0. */
export function scaleOf(value: number): number {
  if (!Number.isFinite(value) || Number.isInteger(value)) return 0;
  const text = String(Math.abs(value));
  const e = text.indexOf('e');
  const mantissa = e < 0 ? text : text.substring(0, e);
  const dot = mantissa.indexOf('.');
  const places = dot < 0 ? 0 : mantissa.length - dot - 1;
  return Math.max(0, places - (e < 0 ? 0 : Number(text.substring(e + 1))));
}

/**
 * `a + b` exactly, as the server adds decimals: both are scaled to integers at their common number of decimal places, added, and
 * scaled back (a subtraction of two close figures, 2500000.11 − 2500000, gives 0.11, not 0.1099999998). Figures beyond 15 digits
 * fall back to the cleaned double sum.
 */
export function add(a: number, b: number): number {
  const x = clean(a);
  const y = clean(b);
  const places = Math.max(scaleOf(x), scaleOf(y));
  const factor = 10 ** places;
  if (places > 15 || Math.abs(x * factor) >= 1e15 || Math.abs(y * factor) >= 1e15) return clean(x + y);
  const total = Math.round(x * factor) + Math.round(y * factor);
  return total === 0 ? 0 : total / factor;
}

/** `a − b` exactly (see {@link add}). */
export function sub(a: number, b: number): number {
  return add(a, -b);
}

/** `a × b` cleaned (the server multiplies decimals exactly). */
export function mul(a: number, b: number): number {
  return clean(a * b);
}

/** `a ÷ b` cleaned; 0 when `b` is 0. */
export function div(a: number, b: number): number {
  return b === 0 ? 0 : clean(a / b);
}

/**
 * The number as a plain decimal literal: no exponent, no trailing zeros, at most `maxDecimals`
 * places (rounded half away from zero), "-0" never. Matches `-?(0|[1-9][0-9]*)(\.[0-9]+)?`.
 */
export function plain(value: number, maxDecimals = 10): string {
  const v = round(value, maxDecimals);
  if (v === 0) return '0';
  // The shortest text that reads back as the double (≤ 15 significant digits after `round`), not `toFixed`, which writes the
  // double's binary expansion: (1234567.12345).toFixed(10) is "1234567.1234500001".
  return (v < 0 ? '-' : '') + expandExponent(String(Math.abs(v)));
}

/** A positive number's JavaScript text without its exponent: "1e-7" → "0.0000001", "1.5e+21" → "1500000000000000000000". */
function expandExponent(text: string): string {
  const e = text.indexOf('e');
  if (e < 0) return text;
  const mantissa = text.substring(0, e);
  const dot = mantissa.indexOf('.');
  const digits = mantissa.replace('.', '');
  const point = (dot < 0 ? mantissa.length : dot) + Number(text.substring(e + 1));
  if (point <= 0) return `0.${'0'.repeat(-point)}${digits}`;
  if (point >= digits.length) return digits + '0'.repeat(point - digits.length);
  return `${digits.substring(0, point)}.${digits.substring(point)}`;
}

/** The number with exactly `decimals` places (a fixed-format field), half away from zero. */
export function fixed(value: number, decimals: number): string {
  const v = round(value, decimals);
  return (v < 0 ? '-' : '') + Math.abs(v).toFixed(decimals);
}
