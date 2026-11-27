/**
 * The till's Egyptian e-receipts (ETA receipt and return receipt v1.2, decision D11, ADR 0015 §14): a port of
 * Tax.Contracts/EtaReceipts.cs. The till builds the receipt from the tax calculation it priced the sale with
 * ({@link buildEtaReceipt}), writes it as `EtaReceiptJson.Write` does ({@link writeEtaReceipt}), hashes its canonical form into its
 * UUID chained to its previous receipt ({@link sealEtaReceipt}), prints the UUID and the QR ({@link etaQrFromJson}) and sends the
 * JSON exactly as hashed. The server recomputes the hash of the text it receives and refuses an online sale whose UUID differs, so
 * every byte follows the C#; the vectors V1–V5 of tests/Makhazin.UnitTests/EtaReceiptTests.cs are asserted in eta-receipt.spec.ts.
 * Browser-only: the hash is Web Crypto's (`crypto.subtle`, a secure context), injectable for tests.
 */
import type { components } from '../../../../core/api/schema';
import type { EtaBranchAddress, EtaReceiptSeller } from '../../../../core/api/api-pos.types';
import type { TaxDocumentResult } from '../../../../core/api/api-tax.types';
import { plain } from './decimal';
import {
  EtaJsonError,
  type EtaJsonObject,
  type EtaJsonValue,
  TAX_ETA_DUPLICATE_PROPERTY,
  TAX_ETA_JSON_INVALID,
  TAX_ETA_NESTED_ARRAY,
  TAX_ETA_NULL_VALUE,
  TAX_ETA_NUMBER_FORMAT,
  TAX_ETA_REQUIRED,
  escapeJsonString,
  etaJsonProperty,
  parseEtaJson,
  writeEtaJson,
} from './eta-json';
import { TAX_INVALID_LINE, TaxCalculationError } from './tax-calculator';

export type { EtaBranchAddress, EtaReceiptSeller };

/** `EtaEnvironment`: the ETA's production or pre-production (test) environment. */
export type EtaEnvironment = components['schemas']['EtaEnvironment'];

// ------------------------------------------------------------------------------------------------
// The receipt v1.2 (the JSON names; the writer writes the C# records' property order, whatever the objects' key order)
// ------------------------------------------------------------------------------------------------

/** `EtaReceiptHeader`. */
export interface EtaReceiptHeader {
  /** UTC, `yyyy-MM-ddTHH:mm:ssZ` ({@link etaTime}). */
  dateTimeIssued?: string | null;
  /** The device's receipt number (≤ 50; `T01-02-000123`). */
  receiptNumber?: string | null;
  /** SHA-256 of the canonical receipt with this field "" ({@link etaUuid}). */
  uuid?: string | null;
  /** The UUID of the same POS's previous receipt or return receipt; "" only on its first one. */
  previousUUID?: string | null;
  /** A corrected receipt: the UUID first printed for the consumer. */
  referenceOldUUID?: string | null;
  /** A return receipt: the sale receipt's UUID (mandatory). */
  referenceUUID?: string | null;
  /** A return receipt: the sale receipt's `dateTimeIssued` (optional). */
  salesIssuedDateTime?: string | null;
  /** A return without a reference (not issued by Makhazin). */
  documentUseReason?: string | null;
  currency?: string | null;
  /** Mandatory when the currency is not EGP. */
  exchangeRate?: number | null;
  sOrderNameCode?: string | null;
  orderdeliveryMode?: string | null;
  grossWeight?: number | null;
  netWeight?: number | null;
}

/** `EtaReceiptDocumentType`: `receiptType` `s` (sale) or `r` (return), `typeVersion` `1.2`. */
export interface EtaReceiptDocumentType {
  receiptType?: string | null;
  typeVersion?: string | null;
}

/** `EtaReceiptBuyer`: `type` B business (its RIN always), P person (national ID from the threshold up), F foreigner. */
export interface EtaReceiptBuyer {
  type?: string | null;
  id?: string | null;
  name?: string | null;
  mobileNumber?: string | null;
  paymentNumber?: string | null;
}

/** `EtaReceiptDiscount`. */
export interface EtaReceiptDiscount {
  amount?: number | null;
  description?: string | null;
  rate?: number | null;
}

/** `EtaTaxableItem`: T1–T20, unique within a line. */
export interface EtaTaxableItem {
  taxType?: string | null;
  amount?: number | null;
  /** V009, Tbl01… */
  subType?: string | null;
  rate?: number | null;
}

/** `EtaTaxTotal`. */
export interface EtaTaxTotal {
  taxType?: string | null;
  amount?: number | null;
}

/** `EtaReceiptItem`: a line. */
export interface EtaReceiptItem {
  internalCode?: string | null;
  description?: string | null;
  /** `GS1` or `EGS`. */
  itemType?: string | null;
  itemCode?: string | null;
  /** The ETA unit type. */
  unitType?: string | null;
  quantity?: number | null;
  /** The unit price before tax (ETA 5 decimals). */
  unitPrice?: number | null;
  /** totalSale − the commercial discounts. */
  netSale?: number | null;
  /** quantity × unitPrice. */
  totalSale?: number | null;
  /** netSale + taxes − withholding (T4) − the item discounts. */
  total?: number | null;
  commercialDiscountData?: readonly EtaReceiptDiscount[] | null;
  itemDiscountData?: readonly EtaReceiptDiscount[] | null;
  additionalCommercialDiscount?: EtaReceiptDiscount | null;
  additionalItemDiscount?: EtaReceiptDiscount | null;
  valueDifference?: number | null;
  taxableItems?: readonly EtaTaxableItem[] | null;
}

/** `EtaReceiptContractor`. */
export interface EtaReceiptContractor {
  name?: string | null;
  amount?: number | null;
  rate?: number | null;
}

/** `EtaReceiptBeneficiary`. */
export interface EtaReceiptBeneficiary {
  amount?: number | null;
  rate?: number | null;
}

/** `EtaReceipt`: a receipt v1.2 (`s`) or a return receipt v1.2 (`r`). Every property is optional here, as in C#. */
export interface EtaReceipt {
  header?: EtaReceiptHeader | null;
  documentType?: EtaReceiptDocumentType | null;
  seller?: EtaReceiptSeller | null;
  buyer?: EtaReceiptBuyer | null;
  itemData?: readonly EtaReceiptItem[] | null;
  /** Σ the lines' `totalSale`. */
  totalSales?: number | null;
  totalCommercialDiscount?: number | null;
  totalItemsDiscount?: number | null;
  extraReceiptDiscountData?: readonly EtaReceiptDiscount[] | null;
  /** Σ the lines' `netSale`. */
  netAmount?: number | null;
  /** Reserved by the ETA: zero only. */
  feesAmount?: number | null;
  /** Σ the lines' `total` − the extra receipt discounts. */
  totalAmount?: number | null;
  taxTotals?: readonly EtaTaxTotal[] | null;
  /** C cash, V card, O other… */
  paymentMethod?: string | null;
  /** Reserved by the ETA: zero only. */
  adjustment?: number | null;
  contractor?: EtaReceiptContractor | null;
  beneficiary?: EtaReceiptBeneficiary | null;
}

/** `EtaSealedReceipt`: a receipt's JSON and its UUID (the JSON carries it in `header.uuid`). */
export interface EtaSealedReceipt {
  json: string;
  uuid: string;
}

/** `EtaReceiptTypes`: the receipt types, the version and the buyer types. */
export const ETA_RECEIPT_TYPES = {
  sale: 's',
  return: 'r',
  version: '1.2',
  buyerBusiness: 'B',
  buyerPerson: 'P',
  buyerForeigner: 'F',
} as const;

/** `EtaReceiptTypes.PaymentMethods`: the ETA payment method of a tender kind (cash C, card V, anything else O). */
export const ETA_PAYMENT_METHODS: Readonly<Record<string, string>> = { Cash: 'C', Card: 'V', Other: 'O' };

/** `EtaReceiptTypes.PaymentMethods[kind]` (the dictionary ignores case); undefined for an unknown kind. */
export function etaPaymentMethod(kind: string): string | undefined {
  const key = Object.keys(ETA_PAYMENT_METHODS).find((k) => k.toLowerCase() === kind.toLowerCase());
  return key === undefined ? undefined : ETA_PAYMENT_METHODS[key];
}

/** `EtaReceipt.IsReturn`. */
export function isEtaReturn(receipt: EtaReceipt): boolean {
  return receipt.documentType?.receiptType === ETA_RECEIPT_TYPES.return;
}

// ------------------------------------------------------------------------------------------------
// JSON text of a receipt (EtaReceiptJson)
// ------------------------------------------------------------------------------------------------

/** What a property holds: a string, a number, an object of fields, or a list of such objects. */
type Field = 'text' | 'number' | { readonly object: Fields } | { readonly list: Fields };

/** The properties of a record in the order the C# record declares them (the order `System.Text.Json` writes them in). */
type Fields = Readonly<Record<string, Field>>;

const ADDRESS: Fields = {
  country: 'text',
  governate: 'text',
  regionCity: 'text',
  street: 'text',
  buildingNumber: 'text',
  postalCode: 'text',
  floor: 'text',
  room: 'text',
  landmark: 'text',
  additionalInformation: 'text',
};

const HEADER: Fields = {
  dateTimeIssued: 'text',
  receiptNumber: 'text',
  uuid: 'text',
  previousUUID: 'text',
  referenceOldUUID: 'text',
  referenceUUID: 'text',
  salesIssuedDateTime: 'text',
  documentUseReason: 'text',
  currency: 'text',
  exchangeRate: 'number',
  sOrderNameCode: 'text',
  orderdeliveryMode: 'text',
  grossWeight: 'number',
  netWeight: 'number',
};

const DOCUMENT_TYPE: Fields = { receiptType: 'text', typeVersion: 'text' };

const SELLER: Fields = {
  rin: 'text',
  companyTradeName: 'text',
  branchCode: 'text',
  branchAddress: { object: ADDRESS },
  deviceSerialNumber: 'text',
  syndicateLicenseNumber: 'text',
  activityCode: 'text',
};

const BUYER: Fields = { type: 'text', id: 'text', name: 'text', mobileNumber: 'text', paymentNumber: 'text' };

const DISCOUNT: Fields = { amount: 'number', description: 'text', rate: 'number' };

const TAXABLE_ITEM: Fields = { taxType: 'text', amount: 'number', subType: 'text', rate: 'number' };

const ITEM: Fields = {
  internalCode: 'text',
  description: 'text',
  itemType: 'text',
  itemCode: 'text',
  unitType: 'text',
  quantity: 'number',
  unitPrice: 'number',
  netSale: 'number',
  totalSale: 'number',
  total: 'number',
  commercialDiscountData: { list: DISCOUNT },
  itemDiscountData: { list: DISCOUNT },
  additionalCommercialDiscount: { object: DISCOUNT },
  additionalItemDiscount: { object: DISCOUNT },
  valueDifference: 'number',
  taxableItems: { list: TAXABLE_ITEM },
};

const RECEIPT: Fields = {
  header: { object: HEADER },
  documentType: { object: DOCUMENT_TYPE },
  seller: { object: SELLER },
  buyer: { object: BUYER },
  itemData: { list: ITEM },
  totalSales: 'number',
  totalCommercialDiscount: 'number',
  totalItemsDiscount: 'number',
  extraReceiptDiscountData: { list: DISCOUNT },
  netAmount: 'number',
  feesAmount: 'number',
  totalAmount: 'number',
  taxTotals: { list: { taxType: 'text', amount: 'number' } },
  paymentMethod: 'text',
  adjustment: 'number',
  contractor: { object: { name: 'text', amount: 'number', rate: 'number' } },
  beneficiary: { object: { amount: 'number', rate: 'number' } },
};

/**
 * `EtaReceiptJson.Write`: compact JSON, the properties in the order of the C# records (other keys of the objects ignored), null
 * and undefined properties left out (`WhenWritingNull`; an empty list is written `[]`), strings escaped as `System.Text.Json`'s
 * relaxed encoder does ({@link escapeJsonString}) and every number in plain notation without trailing zeros
 * ({@link etaNumber}). Throws {@link EtaJsonError} `TAX_ETA_NUMBER_FORMAT` for a number that is not finite.
 */
export function writeEtaReceipt(receipt: EtaReceipt): string {
  const out: string[] = [];
  writeObject(out, receipt, RECEIPT, '');
  return out.join('');
}

function writeObject(out: string[], value: object, fields: Fields, path: string): void {
  const record = value as Readonly<Record<string, unknown>>;
  out.push('{');
  let first = true;
  for (const [name, field] of Object.entries(fields)) {
    const v = record[name];
    if (v === null || v === undefined) continue;
    if (!first) out.push(',');
    first = false;
    out.push(`"${name}":`);
    writeField(out, v, field, path ? `${path}.${name}` : name);
  }
  out.push('}');
}

function writeField(out: string[], value: unknown, field: Field, path: string): void {
  if (field === 'text') {
    if (typeof value !== 'string') throw new TypeError(`${path}: a string is expected.`);
    out.push(escapeJsonString(value));
  } else if (field === 'number') {
    if (typeof value !== 'number') throw new TypeError(`${path}: a number is expected.`);
    out.push(etaNumber(value, path));
  } else if ('object' in field) {
    if (typeof value !== 'object' || value === null) throw new TypeError(`${path}: an object is expected.`);
    writeObject(out, value, field.object, path);
  } else {
    if (!Array.isArray(value)) throw new TypeError(`${path}: a list is expected.`);
    const items: readonly unknown[] = value;
    out.push('[');
    items.forEach((item, i) => {
      if (i > 0) out.push(',');
      if (item === null || item === undefined) out.push('null');
      else writeField(out, item, { object: field.list }, `${path}[${i}]`);
    });
    out.push(']');
  }
}

/**
 * `EtaReceiptJson.Number`: a number in plain notation without trailing zeros (10.00000 → `10`, 11.40 → `11.4`, 0 → `0`), via
 * {@link plain} (at most 10 decimals: a receipt's figures have 6 at most). Throws {@link EtaJsonError} `TAX_ETA_NUMBER_FORMAT`
 * for NaN or an infinity, which a .NET decimal cannot hold.
 */
export function etaNumber(value: number, path = '$'): string {
  if (!Number.isFinite(value)) throw new EtaJsonError(TAX_ETA_NUMBER_FORMAT, path, 'Not a finite number.', String(value));
  return plain(value);
}

/** `EtaReceiptJson.Time`: an instant as the ETA writes it, UTC to the second (truncated), `Z` (`2026-11-20T06:03:00Z`). */
export function etaTime(instant: Date): string {
  return `${instant.toISOString().substring(0, 19)}Z`;
}

const ETA_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?Z$/;

/**
 * `EtaReceiptJson.TryParseTime`: an ETA time, ISO 8601 in UTC ending with `Z`, with or without seconds and fractions; null when it
 * is not one. Stricter than .NET's `DateTimeOffset.TryParse` (which reads other layouts too): the ETA's own form only.
 */
export function etaParseTime(text: string | null | undefined): Date | null {
  const m = text ? ETA_TIME.exec(text) : null;
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map((v) => Number(v ?? 0));
  const ms = m[7] ? Math.floor(Number(`0.${m[7]}`) * 1000) : 0;
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second, ms));
  const valid =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second;
  return valid ? date : null;
}

// ------------------------------------------------------------------------------------------------
// The canonical form (EtaSerializer)
// ------------------------------------------------------------------------------------------------

type Blank = 'none' | 'root' | 'header';

/**
 * `EtaSerializer.Serialize(json, blankUuid)` (ADR 0015 §14.3): from the receipt object, each property is its name upper-cased in
 * double quotes followed by its value: an object's properties the same way, an array its name once and then each element after
 * the array's name again, a string `"` + its decoded value escaped as Newtonsoft does ({@link etaEscape}) + `"`, a number its token
 * exactly as written in quotes (`10.00000` stays `10.00000`). No whitespace, no separators. `blankUuid` writes `header.uuid` as ""
 * whatever it holds (the input of the UUID). Throws {@link EtaJsonError}: `TAX_ETA_JSON_INVALID` (not JSON, or not an object),
 * `TAX_ETA_NULL_VALUE`, `TAX_ETA_NUMBER_FORMAT` (an exponent), `TAX_ETA_NESTED_ARRAY`, `TAX_ETA_DUPLICATE_PROPERTY` (ignoring case).
 */
export function etaCanonical(json: string, blankUuid = false): string {
  return etaCanonicalOf(parseEtaJson(json), blankUuid);
}

/** `EtaSerializer.Serialize(JsonElement, blankUuid)`: the canonical form of a parsed receipt ({@link etaCanonical}). */
export function etaCanonicalOf(receipt: EtaJsonValue, blankUuid = false): string {
  if (receipt.kind !== 'object') throw new EtaJsonError(TAX_ETA_JSON_INVALID, '$', 'A receipt is a JSON object.');
  const out: string[] = [];
  canonicalObject(out, receipt, blankUuid ? 'root' : 'none', '');
  return out.join('');
}

function canonicalObject(out: string[], value: EtaJsonObject, blank: Blank, path: string): void {
  const names = new Set<string>();
  for (const property of value.members) {
    const name = upperInvariant(property.name);
    const at = path.length === 0 ? property.name : `${path}.${property.name}`;
    if (names.has(name)) throw new EtaJsonError(TAX_ETA_DUPLICATE_PROPERTY, at);
    names.add(name);

    out.push(`"${name}"`);
    if (property.value.kind === 'array') {
      property.value.items.forEach((element, index) => {
        if (element.kind === 'array') throw new EtaJsonError(TAX_ETA_NESTED_ARRAY, `${at}[${index}]`);
        out.push(`"${name}"`);
        canonicalValue(out, element, 'none', `${at}[${index}]`);
      });
    } else if (blank === 'header' && name === 'UUID') {
      out.push('""');
    } else {
      canonicalValue(out, property.value, blank === 'root' && name === 'HEADER' ? 'header' : 'none', at);
    }
  }
}

function canonicalValue(out: string[], value: EtaJsonValue, blank: Blank, path: string): void {
  switch (value.kind) {
    case 'object':
      canonicalObject(out, value, blank, path);
      return;
    case 'string':
      out.push(`"${etaEscape(value.value)}"`);
      return;
    case 'number':
      if (!isEtaPlainNumber(value.raw)) throw new EtaJsonError(TAX_ETA_NUMBER_FORMAT, path, 'A number with an exponent.', value.raw);
      out.push(`"${value.raw}"`);
      return;
    case 'boolean':
      out.push(value.value ? '"true"' : '"false"');
      return;
    default:
      throw new EtaJsonError(TAX_ETA_NULL_VALUE, path, 'Leave an absent field out instead of writing null.');
  }
}

/** `EtaSerializer.IsPlainNumber`: `-?(0|[1-9][0-9]*)(\.[0-9]+)?` — what JSON allows, without an exponent. */
export function isEtaPlainNumber(raw: string): boolean {
  return /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(raw);
}

/**
 * `EtaSerializer.Escape`, the escaping of Newtonsoft's `JsonConvert.ToString` (without the quotes): `"` and `\` with a backslash,
 * `\b \f \n \r \t`, the other control characters and U+0085, U+2028, U+2029 as `\u` + 4 lower-case hex digits; every other UTF-16
 * unit as it is (Arabic included).
 */
export function etaEscape(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    switch (c) {
      case 0x22:
        out += '\\"';
        break;
      case 0x5c:
        out += '\\\\';
        break;
      case 0x08:
        out += '\\b';
        break;
      case 0x0c:
        out += '\\f';
        break;
      case 0x0a:
        out += '\\n';
        break;
      case 0x0d:
        out += '\\r';
        break;
      case 0x09:
        out += '\\t';
        break;
      default:
        out += c < 0x20 || c === 0x85 || c === 0x2028 || c === 0x2029 ? `\\u${c.toString(16).padStart(4, '0')}` : value[i];
    }
  }
  return out;
}

/**
 * `string.ToUpperInvariant` (simple case mapping, one code point to one): ASCII as usual; a letter whose full upper case is
 * several letters keeps itself (ß, ŉ, ﬁ) except the Greek letters with ypogegrammeni, which take their one-letter title form; the
 * dotless ı stays (as .NET's invariant casing keeps it). Receipt names are ASCII; this only keeps exotic names deterministic.
 */
function upperInvariant(name: string): string {
  if (/^[\x20-\x7e]*$/.test(name)) return name.toUpperCase();
  let out = '';
  for (const ch of name) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp === 0x131) out += ch;
    else if ((cp >= 0x1f80 && cp <= 0x1f87) || (cp >= 0x1f90 && cp <= 0x1f97) || (cp >= 0x1fa0 && cp <= 0x1fa7)) out += String.fromCodePoint(cp + 8);
    else if (cp === 0x1fb3 || cp === 0x1fc3 || cp === 0x1ff3) out += String.fromCodePoint(cp + 9);
    else {
      const upper = ch.toUpperCase();
      out += [...upper].length === 1 ? upper : ch;
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// The UUID (EtaReceiptUuid)
// ------------------------------------------------------------------------------------------------

/** A SHA-256 digest of bytes; {@link etaSha256} (Web Crypto) by default, injectable where `crypto.subtle` is missing (tests). */
export type EtaDigest = (data: Uint8Array<ArrayBuffer>) => Promise<ArrayBuffer>;

/** SHA-256 with Web Crypto (`crypto.subtle.digest('SHA-256', …)`): browsers expose it in a secure context (HTTPS) only. */
export const etaSha256: EtaDigest = (data) => {
  const subtle = (globalThis.crypto as Crypto | undefined)?.subtle;
  if (!subtle) return Promise.reject(new Error('Web Crypto (crypto.subtle) is not available: e-receipts need a secure context (HTTPS).'));
  return subtle.digest('SHA-256', data);
};

/** `EtaReceiptUuid.Hash`: SHA-256 of the canonical text's UTF-8 bytes, 64 lower-case hex digits. */
export async function etaHash(canonical: string, digest: EtaDigest = etaSha256): Promise<string> {
  const hash = new Uint8Array(await digest(new TextEncoder().encode(canonical)));
  let hex = '';
  for (const b of hash) hex += b.toString(16).padStart(2, '0');
  return hex;
}

/**
 * `EtaReceiptUuid.Compute`: the UUID of a receipt's JSON, the hash of its canonical form with `header.uuid` "" (a receipt carrying
 * its own UUID hashes to it). Rejects with {@link EtaJsonError} where {@link etaCanonical} refuses.
 */
export async function etaUuid(json: string, digest: EtaDigest = etaSha256): Promise<string> {
  return etaHash(etaCanonical(json, true), digest);
}

/** `EtaReceiptUuid.IsValid`: 64 hex digits (the ETA: "a 64-character alphanumeric hash"). */
export function isEtaUuid(text: string | null | undefined): boolean {
  return typeof text === 'string' && /^[0-9A-Fa-f]{64}$/.test(text);
}

/**
 * `EtaReceiptUuid.Seal`. A receipt: written with `header.uuid` "" (a header made when it has none), hashed, written again with the
 * UUID in `header.uuid`: the returned JSON hashes to the returned UUID. A JSON text: hashed as written, then `header.uuid` set in
 * its place and the text written compactly with every other value as written (`JsonNode.ToJsonString`); rejects with
 * `TAX_ETA_REQUIRED` without a `header` object. As in C#, a header without `uuid` gets it added at its end, and that text no longer
 * hashes to its UUID (the canonical form gained the property): give it `"uuid": ""` first, as `EtaReceiptCorrection.Prepare` does.
 */
export async function sealEtaReceipt(receipt: EtaReceipt | string, digest: EtaDigest = etaSha256): Promise<EtaSealedReceipt> {
  if (typeof receipt === 'string') return sealJson(receipt, digest);
  const header: EtaReceiptHeader = { ...(receipt.header ?? {}), uuid: '' };
  const blank: EtaReceipt = { ...receipt, header };
  const uuid = await etaUuid(writeEtaReceipt(blank), digest);
  return { json: writeEtaReceipt({ ...blank, header: { ...header, uuid } }), uuid };
}

async function sealJson(json: string, digest: EtaDigest): Promise<EtaSealedReceipt> {
  const uuid = await etaUuid(json, digest);
  const root = parseEtaJson(json);
  const header = etaJsonProperty(root, 'header');
  if (header?.kind !== 'object') throw new EtaJsonError(TAX_ETA_REQUIRED, 'header');
  const value: EtaJsonValue = { kind: 'string', value: uuid };
  const at = header.members.findIndex((m) => m.name === 'uuid');
  if (at < 0) header.members.push({ name: 'uuid', value });
  else header.members[at] = { name: 'uuid', value };
  return { json: writeEtaJson(root), uuid };
}

// ------------------------------------------------------------------------------------------------
// The QR (EtaReceiptQr)
// ------------------------------------------------------------------------------------------------

/** `EtaReceiptQr.ProductionPortal`. */
export const ETA_PRODUCTION_PORTAL = 'https://invoicing.eta.gov.eg';
/** `EtaReceiptQr.PreProductionPortal`. */
export const ETA_PREPRODUCTION_PORTAL = 'https://preprod.invoicing.eta.gov.eg';

/** `EtaReceiptQr.Portal`: the QR's portal of an environment. */
export function etaPortal(environment: EtaEnvironment): string {
  return environment === 'Production' ? ETA_PRODUCTION_PORTAL : ETA_PREPRODUCTION_PORTAL;
}

/**
 * `EtaReceiptQr.Build`: `{portal}/receipts/search/{uuid}/share/{dateTimeIssued}#Total:{totalAmount},IssuerRIN:{rin}` on one line
 * (the portal's trailing slashes dropped), the values as the receipt writes them (a number total via {@link etaNumber}).
 */
export function etaQr(portalUrl: string, uuid: string, dateTimeIssued: string, totalAmount: string | number, issuerRin: string): string {
  const total = typeof totalAmount === 'number' ? etaNumber(totalAmount) : totalAmount;
  return `${portalUrl.replace(/\/+$/, '')}/receipts/search/${uuid}/share/${dateTimeIssued}#Total:${total},IssuerRIN:${issuerRin}`;
}

/**
 * `EtaReceiptQr.FromJson`: the QR of a receipt's JSON from its `header.uuid`, `header.dateTimeIssued`, `totalAmount` (the number
 * as written) and `seller.rin`; a value that is missing or not a string or number counts as "".
 */
export function etaQrFromJson(portalUrl: string, json: string): string {
  const root = parseEtaJson(json);
  if (root.kind !== 'object') throw new EtaJsonError(TAX_ETA_JSON_INVALID, '$', 'A receipt is a JSON object.');
  const text = (parent: EtaJsonValue | undefined, name: string): string => {
    const v = etaJsonProperty(parent, name);
    return v?.kind === 'string' ? v.value : v?.kind === 'number' ? v.raw : '';
  };
  const header = etaJsonProperty(root, 'header');
  const seller = etaJsonProperty(root, 'seller');
  return etaQr(portalUrl, text(header, 'uuid'), text(header, 'dateTimeIssued'), text(root, 'totalAmount'), text(seller, 'rin'));
}

// ------------------------------------------------------------------------------------------------
// Deadlines (EtaReceiptDeadlines)
// ------------------------------------------------------------------------------------------------

const HOUR = 3_600_000;

/** `EtaReceiptDeadlines.SubmissionWindow`: a receipt reaches the ETA within 24 hours of its `dateTimeIssued`. */
export const ETA_SUBMISSION_HOURS = 24;
/** `EtaReceiptDeadlines.CorrectionWindow`: a correction within 96 hours. */
export const ETA_CORRECTION_HOURS = 96;
/** `EtaReceiptDeadlines.CorrectionWithoutReferenceWindow`: 72 hours when the old UUID was never invalidated. */
export const ETA_CORRECTION_WITHOUT_REFERENCE_HOURS = 72;
/** `EtaReceiptDeadlines.LateRequestMaxAge`: a Late Submission Request covers receipts up to 30 days old. */
export const ETA_LATE_REQUEST_MAX_AGE_DAYS = 30;
/** `EtaReceiptDeadlines.LateRequestSubmitWindow`: then submitted within 48 hours. */
export const ETA_LATE_REQUEST_SUBMIT_HOURS = 48;
/** `EtaReceiptDeadlines.ClockTolerance`: how far ahead of the server a device's clock may be (minutes). */
export const ETA_CLOCK_TOLERANCE_MINUTES = 5;
/** `EtaReceiptDeadlines.AlertHours`: the ages of the oldest unsynced receipt the till warns at; 24 is the deadline itself. */
export const ETA_ALERT_HOURS = [12, 20, 24] as const;

/** The alert level of an unsynced receipt: none (0), 12 h, 20 h or the 24 h deadline. */
export type EtaAlertLevel = 0 | (typeof ETA_ALERT_HOURS)[number];

/** `EtaReceiptDeadlines.SubmitBy`: `dateTimeIssued` + 24 h. */
export function etaSubmitBy(issued: Date): Date {
  return new Date(issued.getTime() + ETA_SUBMISSION_HOURS * HOUR);
}

/** `EtaReceiptDeadlines.CorrectBy`: `dateTimeIssued` + 96 h. */
export function etaCorrectBy(issued: Date): Date {
  return new Date(issued.getTime() + ETA_CORRECTION_HOURS * HOUR);
}

/** `EtaReceiptDeadlines.IsLate`: it reached the server after its deadline (a portal Late Submission Request is needed). */
export function etaIsLate(issued: Date, receivedAt: Date): boolean {
  return receivedAt.getTime() > etaSubmitBy(issued).getTime();
}

/** `EtaReceiptDeadlines.LateRequestCovers`: a Late Submission Request can still cover it (≤ 30 days old). */
export function etaLateRequestCovers(issued: Date, now: Date): boolean {
  return now.getTime() - issued.getTime() <= ETA_LATE_REQUEST_MAX_AGE_DAYS * 24 * HOUR;
}

/** `EtaReceiptDeadlines.IsAhead`: issued more than 5 minutes ahead of the server's clock. */
export function etaIsAhead(issued: Date, serverNow: Date): boolean {
  return issued.getTime() > serverNow.getTime() + ETA_CLOCK_TOLERANCE_MINUTES * 60_000;
}

/** `EtaReceiptDeadlines.AlertLevel`: the level an unsynced receipt issued at `oldest` has reached at `now` (0, 12, 20 or 24). */
export function etaAlertLevel(oldest: Date, now: Date): EtaAlertLevel {
  const age = now.getTime() - oldest.getTime();
  let level: EtaAlertLevel = 0;
  for (const h of ETA_ALERT_HOURS) if (age >= h * HOUR) level = h;
  return level;
}

// ------------------------------------------------------------------------------------------------
// From the tax calculation to the receipt (EtaReceiptBuilder)
// ------------------------------------------------------------------------------------------------

/** `EtaReceiptLineIdentity`: a line's item code and name, its GS1/EGS type and code, and its ETA unit type. */
export interface EtaReceiptLineIdentity {
  internalCode: string;
  description: string;
  itemType: string;
  itemCode: string;
  unitType: string;
}

/** `EtaReceiptBuilder.DiscountDescription`. */
export const ETA_DISCOUNT_DESCRIPTION = 'Discount';

/**
 * `EtaReceiptBuilder.Build` (ADR 0015 §14.2): the lines and totals of a receipt from the tax calculation the sale was priced with
 * (`calculateTaxes`; ETA rounding: 5-decimal line values, 2-decimal taxes). Each line: quantity, the unit price before tax, sales
 * total, the discount as `commercialDiscountData` when > 0, net, the items discount when > 0, the value difference when ≠ 0, the
 * taxes that have an ETA type (`rate` for percentage taxes only), and the payable as `total`; the totals: sales, the discounts
 * when > 0, the extra discount as `extraReceiptDiscountData` when > 0, net, fees 0, the ETA total, the ETA tax totals, the payment
 * method and adjustment 0. `lines` is one identity per line of `taxes`, in order (else `TaxCalculationError('lines',
 * TAX_INVALID_LINE)`); missing figures of an API result count as 0, as a C# decimal.
 */
export function buildEtaReceipt(
  header: EtaReceiptHeader,
  documentType: EtaReceiptDocumentType,
  seller: EtaReceiptSeller,
  buyer: EtaReceiptBuyer,
  lines: readonly EtaReceiptLineIdentity[],
  taxes: TaxDocumentResult,
  paymentMethod: string,
): EtaReceipt {
  if (lines.length !== taxes.lines.length) throw new TaxCalculationError('lines', TAX_INVALID_LINE);
  const discount = (amount: number): EtaReceiptDiscount[] => [{ amount, description: ETA_DISCOUNT_DESCRIPTION }];

  const itemData = taxes.lines.map((l, i): EtaReceiptItem => {
    const id = lines[i];
    const lineDiscount = l.discount ?? 0;
    const itemsDiscount = l.itemsDiscount ?? 0;
    const valueDifference = l.valueDifference ?? 0;
    return {
      internalCode: id.internalCode,
      description: id.description,
      itemType: id.itemType,
      itemCode: id.itemCode,
      unitType: id.unitType,
      quantity: l.quantity ?? 0,
      unitPrice: l.unitPrice ?? 0,
      totalSale: l.salesTotal ?? 0,
      commercialDiscountData: lineDiscount > 0 ? discount(lineDiscount) : null,
      netSale: l.net ?? 0,
      itemDiscountData: itemsDiscount > 0 ? discount(itemsDiscount) : null,
      valueDifference: valueDifference !== 0 ? valueDifference : null,
      taxableItems: (l.taxes ?? [])
        .filter((t) => t.code.authorityTaxType != null)
        .map(
          (t): EtaTaxableItem => ({
            taxType: t.code.authorityTaxType,
            amount: t.amount,
            subType: t.code.authoritySubtype ?? '',
            rate: (t.code.rateKind ?? 'Percent') === 'Percent' ? t.rate : null,
          }),
        ),
      total: l.payable ?? 0,
    };
  });

  const discountTotal = taxes.discountTotal ?? 0;
  const itemsDiscountTotal = taxes.itemsDiscountTotal ?? 0;
  const extraDiscount = taxes.extraDiscount ?? 0;
  return {
    header,
    documentType,
    seller,
    buyer,
    itemData,
    totalSales: taxes.salesTotal ?? 0,
    totalCommercialDiscount: discountTotal > 0 ? discountTotal : null,
    totalItemsDiscount: itemsDiscountTotal > 0 ? itemsDiscountTotal : null,
    extraReceiptDiscountData: extraDiscount > 0 ? discount(extraDiscount) : null,
    netAmount: taxes.netAmount ?? 0,
    feesAmount: 0,
    totalAmount: taxes.authorityTotal ?? 0,
    taxTotals: (taxes.authorityTotals ?? []).map((t): EtaTaxTotal => ({ taxType: t.taxType, amount: t.amount })),
    paymentMethod,
    adjustment: 0,
  };
}
