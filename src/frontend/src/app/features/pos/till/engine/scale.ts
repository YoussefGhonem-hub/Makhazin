/**
 * Scale labels at the till (ADR 0015 §7, SPEC §5.8): a port of the server's `ScaleBarcodes` (Inventory.Contracts/Rules.cs; `TryParse`,
 * `IsValid`, `Build`, `CheckDigit`), of `ItemCodes.IsValidGs1` (Tax.Contracts/EInvoicing.cs) and of `PosScale.Line`
 * (Pos.Contracts/PosRules.cs).
 */
import type { components } from '../../../../core/api/schema';
import type { ScaleBarcodeFormatInfo } from '../../../../core/api/api-pos.types';
import { div, mul, round } from './decimal';

/** `ScaleValueKind`: the label carries the weight or the price of what was weighed. */
export type ScaleValueKind = components['schemas']['ScaleValueKind'];

/** `ScaleBarcodeReading`: the item's scale code and the weight (in the format's weight unit) or the price. */
export interface ScaleBarcodeReading {
  formatCode: string;
  itemCode: string;
  valueKind: ScaleValueKind;
  value: number;
  weightUnitCode: string;
}

/** `InventoryErrorCodes.InvalidScaleFormat`. */
export const INV_INVALID_SCALE_FORMAT = 'INV_INVALID_SCALE_FORMAT';

/** What `ScaleBarcodes.Build` refuses (the server's `ApiException.BadRequest(INV_INVALID_SCALE_FORMAT)`). */
export class ScaleFormatError extends Error {
  readonly code = INV_INVALID_SCALE_FORMAT;

  constructor(message = 'The scale label cannot be built with this format.') {
    super(message);
    this.name = 'ScaleFormatError';
  }
}

const DIGITS = /^[0-9]+$/;

/**
 * The scanned text as `ArabicText.Normalize(…).Replace(" ", "")` leaves it for a label: Arabic-Indic and Eastern Arabic-Indic digits
 * as 0–9, tashkeel and tatweel dropped, whitespace removed. (The letter folding of `Normalize` cannot turn a letter into a digit, so
 * it is left out: such a code is refused either way.)
 */
export function normalizeScannedCode(code: string | null | undefined): string {
  if (code == null || code.trim() === '') return '';
  let out = '';
  for (const c of code.normalize('NFC')) {
    const u = c.charCodeAt(0);
    if ((u >= 0x064b && u <= 0x065f) || u === 0x0670 || u === 0x0640) continue;
    if (u >= 0x0660 && u <= 0x0669) out += String.fromCharCode(48 + u - 0x0660);
    else if (u >= 0x06f0 && u <= 0x06f9) out += String.fromCharCode(48 + u - 0x06f0);
    else if (!/\s/.test(c)) out += c;
  }
  return out;
}

/** `ItemCodes.IsValidGs1`: a GTIN-8/12/13/14 with a right check digit. */
export function isValidGs1(code: string | null | undefined): boolean {
  if (code == null || ![8, 12, 13, 14].includes(code.length) || !DIGITS.test(code)) return false;
  let total = 0;
  for (let i = code.length - 2; i >= 0; i--) {
    const digit = code.charCodeAt(i) - 48;
    // From the right, excluding the check digit: weights 3, 1, 3, 1...
    total += (code.length - 2 - i) % 2 === 0 ? digit * 3 : digit;
  }
  return (10 - (total % 10)) % 10 === code.charCodeAt(code.length - 1) - 48;
}

/** `ScaleBarcodes.CheckDigit`: the GS1 check digit of a code without it (weights 3, 1, 3… from the right). */
export function gs1CheckDigit(body: string): string {
  let total = 0;
  for (let i = body.length - 1; i >= 0; i--) {
    const digit = body.charCodeAt(i) - 48;
    total += (body.length - 1 - i) % 2 === 0 ? digit * 3 : digit;
  }
  return String.fromCharCode(48 + ((10 - (total % 10)) % 10));
}

/** `ScaleBarcodes.IsValid`: prefix + item code + value + check digit = total length, each within its bounds. */
export function isValidScaleFormat(f: ScaleBarcodeFormatInfo): boolean {
  return (
    f.prefix.length >= 1 &&
    f.prefix.length <= 3 &&
    DIGITS.test(f.prefix) &&
    f.itemCodeLength >= 1 &&
    f.itemCodeLength <= 8 &&
    f.valueLength >= 3 &&
    f.valueLength <= 7 &&
    f.valueDecimals >= 0 &&
    f.valueDecimals < f.valueLength &&
    f.totalLength >= 8 &&
    f.totalLength <= 14 &&
    f.prefix.length + f.itemCodeLength + f.valueLength + (f.hasCheckDigit ? 1 : 0) === f.totalLength
  );
}

/**
 * `ScaleBarcodes.TryParse`: reads a scanned code with the first active, valid format (the longest prefix first) whose prefix and
 * length match; with a check digit the whole code must be a valid GS1 code, so a misread label is refused rather than sold at a
 * wrong weight. Null when the code is not a scale label.
 */
export function parseScaleBarcode(code: string | null | undefined, formats: readonly ScaleBarcodeFormatInfo[]): ScaleBarcodeReading | null {
  const text = normalizeScannedCode(code);
  if (text.length === 0 || !DIGITS.test(text)) return null;
  const usable = formats.filter((f) => f.isActive && isValidScaleFormat(f)).sort((a, b) => b.prefix.length - a.prefix.length);
  for (const f of usable) {
    if (text.length !== f.totalLength || !text.startsWith(f.prefix)) continue;
    if (f.hasCheckDigit && !isValidGs1(text)) continue;
    const itemCode = text.substring(f.prefix.length, f.prefix.length + f.itemCodeLength);
    const digits = text.substring(f.prefix.length + f.itemCodeLength, f.prefix.length + f.itemCodeLength + f.valueLength);
    // decimal.Parse(digits) / 10^decimals, read as decimal text so 01255 with 3 decimals is exactly 1.255.
    const value = Number(`${digits}e-${f.valueDecimals}`);
    return { formatCode: f.code, itemCode, valueKind: f.valueKind, value, weightUnitCode: f.weightUnitCode };
  }
  return null;
}

/** `ScaleBarcodes.Build`: a label with its check digit (for tests and the PLU export to scales). Throws {@link ScaleFormatError}. */
export function buildScaleBarcode(f: ScaleBarcodeFormatInfo, itemCode: string, value: number): string {
  if (!isValidScaleFormat(f) || itemCode.length > f.itemCodeLength || !/^[0-9]*$/.test(itemCode)) throw new ScaleFormatError();
  const scaled = round(mul(value, 10 ** f.valueDecimals), 0);
  const digits = String(Math.trunc(scaled));
  if (scaled < 0 || digits.length > f.valueLength) throw new ScaleFormatError(`The value ${value} does not fit the label.`);
  const body = f.prefix + itemCode.padStart(f.itemCodeLength, '0') + digits.padStart(f.valueLength, '0');
  return f.hasCheckDigit ? body + gs1CheckDigit(body) : body;
}

/**
 * `PosScale.Line`: a weight label sells its weight at the unit price, a price label the weight its price buys. Returns the quantity in
 * the item's priced unit and the line amount before discounts; zeros when the value or the price is not positive.
 */
export function scaleLine(isPrice: boolean, value: number, unitPrice: number, quantityDecimals = 3, amountDecimals = 2): { quantity: number; amount: number } {
  if (value <= 0 || unitPrice <= 0) return { quantity: 0, amount: 0 };
  return isPrice
    ? { quantity: round(div(value, unitPrice), quantityDecimals), amount: value }
    : { quantity: value, amount: round(mul(value, unitPrice), amountDecimals) };
}
