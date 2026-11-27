/**
 * The ZATCA Phase 1 QR of a printed simplified tax invoice (ADR 0015 §6 "Receipt print"; a port of Tax.Contracts/EInvoicing.cs
 * `ZatcaQr`): tags 1–5 — seller name, VAT registration number, timestamp, total with VAT, VAT total — each as one tag byte, one length
 * byte and its UTF-8 bytes, then Base64.
 */
export class ZatcaQrError extends Error {
  constructor(readonly tag: number) {
    super(`TAX_QR_FIELD_TOO_LONG: tag ${tag}`);
    this.name = 'ZatcaQrError';
  }
}

/** `ZatcaQr.Timestamp`: UTC, `yyyy-MM-ddTHH:mm:ssZ`. */
export function zatcaTimestamp(issuedAt: string | Date): string {
  const date = typeof issuedAt === 'string' ? new Date(issuedAt) : issuedAt;
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** `ZatcaQr.Amount`: two decimals, invariant (midpoint away from zero, as C# formats a decimal). */
export function zatcaAmount(amount: number): string {
  const sign = amount < 0 ? '-' : '';
  const cents = Math.round(Math.abs(amount) * 100 + 1e-9);
  return `${sign}${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

/** `ZatcaQr.Build`: the Base64 payload; throws {@link ZatcaQrError} when a value is over 255 UTF-8 bytes. */
export function zatcaQr(sellerName: string, vatNumber: string, timestamp: string, totalWithVat: string, vatTotal: string): string {
  const encoder = new TextEncoder();
  const bytes: number[] = [];
  [sellerName, vatNumber, timestamp, totalWithVat, vatTotal].forEach((value, i) => {
    const data = encoder.encode(value);
    if (data.length > 255) throw new ZatcaQrError(i + 1);
    bytes.push(i + 1, data.length, ...data);
  });
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** `ZatcaQr.Build(seller, vat, issuedAt, total, vat)` with a time and amounts. */
export function zatcaQrOf(sellerName: string, vatNumber: string, issuedAt: string | Date, total: number, vat: number): string {
  return zatcaQr(sellerName, vatNumber, zatcaTimestamp(issuedAt), zatcaAmount(total), zatcaAmount(vat));
}

/** `ZatcaQr.Decode`: the tags of a payload (for the tests). */
export function decodeZatcaQr(base64: string): Record<number, string> {
  const binary = atob(base64);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  const decoder = new TextDecoder();
  const out: Record<number, string> = {};
  for (let i = 0; i + 1 < bytes.length; ) {
    const tag = bytes[i];
    const length = bytes[i + 1];
    out[tag] = decoder.decode(bytes.slice(i + 2, i + 2 + length));
    i += 2 + length;
  }
  return out;
}
