import type { ItemBarcodeDto, ItemDto, SaveItemRequest } from '../../../core/api/api-inventory.types';
import { toWesternDigits } from '../../../core/i18n/format';

/** What an item is saved with, from what the server answered (activating one changes one field and keeps the rest). */
export function saveBodyOf(item: ItemDto): SaveItemRequest {
  return {
    code: item.code,
    nameAr: item.nameAr,
    nameEn: item.nameEn,
    baseUnitId: item.baseUnitId,
    type: item.type,
    tracking: item.tracking,
    hasExpiry: item.hasExpiry,
    expiryAlertDays: item.expiryAlertDays,
    categoryId: item.categoryId,
    groupId: item.groupId,
    brandId: item.brandId,
    units: item.units.filter((u) => !u.isBase).map((u) => ({ unitId: u.unitId, factor: u.factor })),
    purchaseUnitId: item.purchaseUnitId,
    salesUnitId: item.salesUnitId,
    barcodes: item.barcodes.map((b) => ({ barcode: b.barcode, unitId: b.unitId, isPrimary: b.isPrimary })),
    taxCategoryId: item.taxCategoryId,
    taxCodeType: item.taxCodeType,
    taxItemCode: item.taxItemCode,
    hsCode: item.hsCode,
    countryOfOrigin: item.countryOfOrigin,
    weight: item.weight,
    volume: item.volume,
    isWeighed: item.isWeighed,
    scaleCode: item.scaleCode,
    isActive: item.isActive,
    purchaseBlocked: item.purchaseBlocked,
    salesBlocked: item.salesBlocked,
    isTemplate: item.isTemplate,
    size: item.size,
    color: item.color,
    packSize: item.packSize,
    description: item.description,
    notes: item.notes,
    issuePolicy: item.issuePolicy,
    rowVersion: item.rowVersion,
  };
}

/** A copy of an item to start a new one from: no code, no barcodes, no scale code, never a variant or a stale row version. */
export function duplicateOf(item: ItemDto): SaveItemRequest {
  return { ...saveBodyOf(item), code: null, barcodes: [], scaleCode: null, isActive: true, isTemplate: item.isTemplate, rowVersion: null };
}

/** The GS1 check digit of the digits before it (weights 3 and 1 from the right). */
export function gtinCheckDigit(body: string): number {
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
}

/** A GTIN-8, 12, 13 or 14 with a right check digit. */
export function isGtin(code: string): boolean {
  const digits = toWesternDigits(code).trim();
  return /^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(digits) && gtinCheckDigit(digits.slice(0, -1)) === Number(digits.at(-1));
}

/** What to tell about a typed barcode: a wrong check digit on a GTIN-length number is most likely a typing mistake. */
export function barcodeHint(code: string): 'ok' | 'badCheckDigit' | 'other' {
  const digits = toWesternDigits(code).trim();
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(digits)) return 'other';
  return isGtin(digits) ? 'ok' : 'badCheckDigit';
}

/** The first problem of an item's barcodes: one typed twice, or two marked as the main one. */
export function barcodesProblem(barcodes: readonly Pick<ItemBarcodeDto, 'barcode' | 'isPrimary'>[]): 'duplicate' | 'primary' | null {
  const codes = barcodes.map((b) => toWesternDigits(b.barcode).replace(/\s+/g, '').toUpperCase()).filter(Boolean);
  if (new Set(codes).size !== codes.length) return 'duplicate';
  return barcodes.filter((b) => b.isPrimary).length > 1 ? 'primary' : null;
}

/** The first problem of the other units: one chosen twice, the base unit again, or a factor that is not positive. */
export function unitsProblem(baseUnitId: string | null, units: readonly { unitId: string | null; factor: number | null }[]): 'duplicate' | 'base' | 'factor' | 'missing' | null {
  const seen = new Set<string>();
  for (const u of units) {
    if (!u.unitId) return 'missing';
    if (u.unitId === baseUnitId) return 'base';
    if (seen.has(u.unitId)) return 'duplicate';
    seen.add(u.unitId);
    if (!u.factor || u.factor <= 0) return 'factor';
  }
  return null;
}

/** What a type allows: only stockable items are tracked; expiry belongs to batches. */
export function trackingRules(type: string, tracking: string): { tracking: boolean; expiry: boolean } {
  return { tracking: type === 'Stockable', expiry: type === 'Stockable' && tracking === 'Batch' };
}
