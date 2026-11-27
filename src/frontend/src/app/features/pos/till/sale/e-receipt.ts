import type { CatalogItem, CatalogUnit, EReceiptItem, PosPaymentKind, SnapshotEReceipt } from '../../../../core/api/api-pos.types';
import type { TaxDocumentResult } from '../../../../core/api/api-tax.types';
import {
  buildEtaReceipt,
  ETA_RECEIPT_TYPES,
  etaPaymentMethod,
  etaQrFromJson,
  sealEtaReceipt,
  type EtaDigest,
  type EtaReceiptBuyer,
  type EtaReceiptLineIdentity,
  etaSha256,
} from '../engine/eta-receipt';
import type { TenderLine } from '../engine/pos-rules';
import type { CartBuyer, CartCustomer } from './cart';

/**
 * The Egyptian e-receipt of a sale or a return at the till (D11, ADR 0015 §14.2), as the integration tests' `Till.Build` makes it: the
 * lines' identities from the catalog, the buyer, the payment method of the largest tender, `previousUUID` the chain head, sealed (the
 * UUID is the hash of the JSON exactly as it is sent), with its QR.
 */
export interface EtaLookups {
  item(id: string): CatalogItem | null;
  unit(id: string): CatalogUnit | null;
}

/** Are e-receipts issued today? The company's setting is on (a section in the snapshot) from its `enabledFrom` date. */
export function eReceiptsOn(config: SnapshotEReceipt | null | undefined, today: string): config is SnapshotEReceipt {
  return !!config && (!config.enabledFrom || config.enabledFrom.slice(0, 10) <= today);
}

/**
 * One identity per line (PosFixtures `Build`): the item's code and Arabic name, its GS1/EGS type and code (`taxCode`; EGS and "" when the
 * catalog has none: the server refuses it as invalid, which is what it is), the ETA unit type of the line's unit code.
 */
export function etaLineIdentities(
  config: Pick<SnapshotEReceipt, 'unitTypes'>,
  lookups: EtaLookups,
  lines: readonly { itemId: string; unitId?: string | null }[],
): EtaReceiptLineIdentity[] {
  return lines.map((line) => {
    const item = lookups.item(line.itemId);
    const unitId = line.unitId ?? item?.salesUnitId ?? item?.baseUnitId ?? null;
    const code = unitCode(item, unitId, lookups);
    return {
      internalCode: item?.code ?? '',
      description: item?.nameAr ?? '',
      itemType: item?.taxCode?.type ?? 'EGS',
      itemCode: item?.taxCode?.code ?? '',
      unitType: config.unitTypes[code] ?? code,
    };
  });
}

function unitCode(item: CatalogItem | null, unitId: string | null, lookups: EtaLookups): string {
  if (!unitId) return '';
  return item?.units.find((u) => u.unitId === unitId)?.code ?? lookups.unit(unitId)?.code ?? '';
}

/** Is the walk-in buyer's national ID and name required? From the company's threshold up (§14.1: 150,000 EGP by default). */
export function buyerIdRequired(config: Pick<SnapshotEReceipt, 'buyerIdThreshold'> | null | undefined, total: number): boolean {
  return !!config && config.buyerIdThreshold > 0 && total >= config.buyerIdThreshold;
}

/**
 * The receipt's buyer: a customer with a tax number is a business (`B`, its RIN and name, always); anyone else a person (`P`), with the
 * national ID and name when given (required from the threshold up).
 */
export function etaBuyer(customer: CartCustomer | null | undefined, buyer: CartBuyer | null | undefined): EtaReceiptBuyer {
  const rin = customer?.taxNumber?.trim();
  if (customer && rin) return { type: ETA_RECEIPT_TYPES.buyerBusiness, id: rin, name: customer.nameAr || customer.nameEn };
  const id = buyer?.nationalId?.trim();
  const name = buyer?.name?.trim() || (customer ? customer.nameAr || customer.nameEn : '');
  const person: EtaReceiptBuyer = { type: ETA_RECEIPT_TYPES.buyerPerson };
  if (id) person.id = id;
  if (id && name) person.name = name;
  return person;
}

/** The ETA payment method: the kind of the largest tender (by what it paid), as the snapshot maps it (C cash, V card, O other). */
export function etaPaymentFor(config: Pick<SnapshotEReceipt, 'paymentMethods'>, tenders: readonly Pick<TenderLine, 'kind' | 'applied'>[]): string {
  let kind: PosPaymentKind = 'Cash';
  let largest = -Infinity;
  for (const t of tenders) {
    if (t.applied > largest) {
      largest = t.applied;
      kind = t.kind;
    }
  }
  return config.paymentMethods[kind] ?? etaPaymentMethod(kind) ?? 'C';
}

export interface EtaIssueInput {
  config: SnapshotEReceipt;
  kind: 'Sale' | 'Return';
  number: string;
  /** `TillClock.etaIssuedAt()`. */
  issuedAt: string;
  /** The chain head's UUID ("" for the device's first receipt). */
  previousUuid: string;
  identities: readonly EtaReceiptLineIdentity[];
  taxes: TaxDocumentResult;
  buyer: EtaReceiptBuyer;
  paymentMethod: string;
  /** A return: the sale's UUID and its `dateTimeIssued`. */
  referenceUuid?: string | null;
  salesIssuedDateTime?: string | null;
}

export interface IssuedEReceipt extends EReceiptItem {
  qr: string;
  issuedAt: string;
}

/** Builds, seals and QR-codes the receipt (§14.2 steps 2–3). The caller advances the chain head. */
export async function issueEReceipt(input: EtaIssueInput, digest: EtaDigest = etaSha256): Promise<IssuedEReceipt> {
  const isReturn = input.kind === 'Return';
  const receipt = buildEtaReceipt(
    {
      dateTimeIssued: input.issuedAt,
      receiptNumber: input.number,
      uuid: '',
      previousUUID: input.previousUuid,
      referenceUUID: isReturn ? (input.referenceUuid ?? null) : null,
      salesIssuedDateTime: isReturn ? (input.salesIssuedDateTime ?? null) : null,
      currency: input.config.currencyCode,
    },
    { receiptType: isReturn ? ETA_RECEIPT_TYPES.return : ETA_RECEIPT_TYPES.sale, typeVersion: input.config.typeVersion },
    input.config.seller,
    input.buyer,
    input.identities,
    input.taxes,
    input.paymentMethod,
  );
  const sealed = await sealEtaReceipt(receipt, digest);
  return { json: sealed.json, uuid: sealed.uuid, qr: etaQrFromJson(input.config.portalUrl, sealed.json), issuedAt: input.issuedAt };
}
