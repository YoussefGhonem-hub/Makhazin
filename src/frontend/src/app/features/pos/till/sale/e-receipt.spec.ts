import { describe, expect, it } from 'vitest';
import { etaUuid } from '../engine/eta-receipt';
import { priceReturn, priceSale } from '../engine/sale-pricing';
import { buyerIdRequired, eReceiptsOn, etaBuyer, etaLineIdentities, etaPaymentFor, issueEReceipt } from './e-receipt';
import { E_RECEIPT, LOOKUPS, T, TAXES, pricingContext } from './sale-testing';

describe("the till's e-receipt (D11)", () => {
  it('is issued from the setting date on', () => {
    expect(eReceiptsOn(E_RECEIPT, '2026-11-20')).toBe(true);
    expect(eReceiptsOn(E_RECEIPT, '2026-10-31')).toBe(false);
    expect(eReceiptsOn({ ...E_RECEIPT, enabledFrom: null }, '2020-01-01')).toBe(true);
    expect(eReceiptsOn(null, '2026-11-20')).toBe(false);
  });

  it('identifies each line by the item code and name, its EGS code and the ETA unit type', () => {
    expect(etaLineIdentities(E_RECEIPT, LOOKUPS, [{ itemId: T.a, unitId: T.pcs }, { itemId: T.w }])).toEqual([
      { internalCode: 'RICE', description: 'أرز', itemType: 'EGS', itemCode: 'EG-123456789-RICE', unitType: 'EA' },
      { internalCode: 'CHEESE', description: 'جبن', itemType: 'EGS', itemCode: 'EG-123456789-CHEESE', unitType: 'KGM' },
    ]);
  });

  it('names a business buyer with its RIN, a person with the national ID from the threshold up', () => {
    const customer = { id: 'c1', nameAr: 'شركة الأمل', nameEn: 'Al Amal', mobile: null, taxNumber: '200300400', partnerGroupId: null, pending: false };
    expect(etaBuyer(customer, null)).toEqual({ type: 'B', id: '200300400', name: 'شركة الأمل' });
    expect(etaBuyer({ ...customer, taxNumber: null }, null)).toEqual({ type: 'P' });
    expect(etaBuyer(null, null)).toEqual({ type: 'P' });
    expect(etaBuyer(null, { name: 'منى', nationalId: '29001011234567' })).toEqual({ type: 'P', id: '29001011234567', name: 'منى' });
    expect(buyerIdRequired(E_RECEIPT, 149_999.99)).toBe(false);
    expect(buyerIdRequired(E_RECEIPT, 150_000)).toBe(true);
    expect(buyerIdRequired(null, 1e9)).toBe(false);
  });

  it("takes the largest tender's payment method", () => {
    expect(etaPaymentFor(E_RECEIPT, [{ kind: 'Cash', applied: 40 }, { kind: 'Card', applied: 74 }])).toBe('V');
    expect(etaPaymentFor(E_RECEIPT, [{ kind: 'Cash', applied: 74 }, { kind: 'Card', applied: 40 }])).toBe('C');
    expect(etaPaymentFor(E_RECEIPT, [])).toBe('C');
  });

  it('seals a sale chained to the head and a return naming its sale; the UUID is the hash of the JSON sent', async () => {
    const priced = priceSale(pricingContext(), [{ itemId: T.a, quantity: 2 }]);
    const sale = await issueEReceipt({
      config: E_RECEIPT,
      kind: 'Sale',
      number: 'T01-02-000124',
      issuedAt: '2026-11-20T06:03:00Z',
      previousUuid: 'a'.repeat(64),
      identities: etaLineIdentities(E_RECEIPT, LOOKUPS, priced.lines),
      taxes: priced.result,
      buyer: etaBuyer(null, null),
      paymentMethod: 'C',
    });
    expect(sale.uuid).toMatch(/^[0-9a-f]{64}$/);
    expect(await etaUuid(sale.json)).toBe(sale.uuid);
    const json = JSON.parse(sale.json);
    expect(json.header).toMatchObject({ dateTimeIssued: '2026-11-20T06:03:00Z', receiptNumber: 'T01-02-000124', uuid: sale.uuid, previousUUID: 'a'.repeat(64), currency: 'EGP' });
    expect(json.header.referenceUUID).toBeUndefined();
    expect(json.documentType).toEqual({ receiptType: 's', typeVersion: '1.2' });
    expect(json.seller.deviceSerialNumber).toBe('MKZ-0123456789ABCDEF');
    expect(json.totalAmount).toBe(228);
    expect(json.itemData[0]).toMatchObject({ internalCode: 'RICE', quantity: 2, unitPrice: 100, totalSale: 200, netSale: 200, total: 228 });
    expect(json.taxTotals).toEqual([{ taxType: 'T1', amount: 28 }]);
    expect(sale.qr).toBe(`https://preprod.invoicing.eta.gov.eg/receipts/search/${sale.uuid}/share/2026-11-20T06:03:00Z#Total:228,IssuerRIN:123456789`);

    const credit = priceReturn(TAXES.rules, [{ quantity: 1, postingNet: priced.result.lines[0].postingNet, soldQuantity: 2, taxes: TAXES.rates }]);
    const ret = await issueEReceipt({
      config: E_RECEIPT,
      kind: 'Return',
      number: 'T01-02-000125',
      issuedAt: '2026-11-20T06:10:00Z',
      previousUuid: sale.uuid,
      identities: etaLineIdentities(E_RECEIPT, LOOKUPS, [{ itemId: T.a }]),
      taxes: credit,
      buyer: etaBuyer(null, null),
      paymentMethod: 'C',
      referenceUuid: sale.uuid,
      salesIssuedDateTime: '2026-11-20T06:03:00Z',
    });
    const back = JSON.parse(ret.json);
    expect(await etaUuid(ret.json)).toBe(ret.uuid);
    expect(back.documentType.receiptType).toBe('r');
    expect(back.header).toMatchObject({ previousUUID: sale.uuid, referenceUUID: sale.uuid, salesIssuedDateTime: '2026-11-20T06:03:00Z' });
    expect(back.totalAmount).toBe(114);
  });
});
