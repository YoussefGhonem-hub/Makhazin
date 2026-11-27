import { describe, expect, it } from 'vitest';
import type { TaxCodeSnapshot } from '../../../../core/api/api-pos.types';
import { div, plain, round } from './decimal';
import {
  EtaJsonError,
  TAX_ETA_DUPLICATE_PROPERTY,
  TAX_ETA_JSON_INVALID,
  TAX_ETA_NESTED_ARRAY,
  TAX_ETA_NULL_VALUE,
  TAX_ETA_NUMBER_FORMAT,
  TAX_ETA_REQUIRED,
} from './eta-json';
import {
  ETA_PAYMENT_METHODS,
  ETA_RECEIPT_TYPES,
  buildEtaReceipt,
  etaAlertLevel,
  etaCanonical,
  etaCorrectBy,
  etaHash,
  etaIsAhead,
  etaIsLate,
  etaLateRequestCovers,
  etaNumber,
  etaParseTime,
  etaPaymentMethod,
  etaPortal,
  etaQr,
  etaQrFromJson,
  etaSubmitBy,
  etaTime,
  etaUuid,
  isEtaPlainNumber,
  isEtaReturn,
  isEtaUuid,
  sealEtaReceipt,
  writeEtaReceipt,
  type EtaReceipt,
  type EtaReceiptLineIdentity,
  type EtaReceiptSeller,
} from './eta-receipt';
import { TAX_INVALID_LINE, TaxCalculationError, calculateTaxes, taxRoundingRulesFor } from './tax-calculator';

// The parity proof of the port: the vectors of the server's EtaReceiptTests.cs (UnitTests, ADR 0015 §14.3), the inputs copied as
// the C# literals spell them. A C# raw string (""" … """) keeps its backslashes: here String.raw. Its indentation is dropped up to
// the closing quotes and its lines end as the source file's (CRLF there, LF here): whitespace never reaches the canonical form.

const V1_UUID = '1d0cf81f558b1f989a9ce447711fa6f89f35d0243d2e7a02f4e7dfe8b3c01c1d';
const V2_UUID = 'c3420ab8c20f91d93b25be99217a591e1fcd42433c2d236761082255d7f45404';
const V3_UUID = '90780fcdde5d2c953f96dd80c60968f58b7ee7801afefd928d5bc4e230d0ec90';
const V4_UUID = 'c5aba4b0aa1919f228d1fefd879512e28f8a17fc567d5eb5f61d413a1c932648';
const V5_UUID = 'd53c88e544f54c102429d2331f7b9ceae6a659e34bd8d93a523d05453389deec';

/** A JSON escape spelled without its two characters, as the C# test does (`U`): the fixtures keep their escapes as text. */
const U = '\\u';

/** Characters by code point (a fixture never relies on how an editor or a tool writes them). */
const chars = (...codePoints: number[]): string => String.fromCodePoint(...codePoints);

/** V1: the rules on a small object (values as written, nested objects, arrays, an empty array, escapes). */
const V1 = String.raw`{"a":"0.0","b":{"c":1.10,"d":-0.5},"items":[{"x":"y"},{"x":"z"}],"empty":[],"q":"say \"hi\"","s":"a\nb${U}2028c\/d\\e ${U}0645"}`;

const V1_CANONICAL = String.raw`"A""0.0""B""C""1.10""D""-0.5""ITEMS""ITEMS""X""y""ITEMS""X""z""EMPTY""Q""say \"hi\"""S""a\nb${U}2028c/d\\e م"`;

const SELLER = [
  '"seller": {',
  '    "rin": "123456789",',
  '    "companyTradeName": "شركة مخازن للتجارة",',
  '    "branchCode": "0",',
  '    "branchAddress": { "country": "EG", "governate": "القاهرة", "regionCity": "مدينة نصر", "street": "عباس العقاد", "buildingNumber": "12" },',
  '    "deviceSerialNumber": "MKZ-3F9A0C51D2E47B86",',
  '    "activityCode": "4711"',
  '  }',
].join('\n');

/** V2: the device's first receipt (`previousUUID` ""), two lines, numbers written with trailing zeros. */
const V2 = (uuid = ''): string => String.raw`{
  "header": {
    "dateTimeIssued": "2026-11-20T06:03:00Z",
    "receiptNumber": "T01-01-000001",
    "uuid": "${uuid}",
    "previousUUID": "",
    "currency": "EGP"
  },
  "documentType": { "receiptType": "s", "typeVersion": "1.2" },
  ${SELLER},
  "buyer": { "type": "P" },
  "itemData": [
    {
      "internalCode": "BREAD", "description": "خبز \"بلدي\"", "itemType": "EGS", "itemCode": "EG-123456789-BREAD", "unitType": "EA",
      "quantity": 2, "unitPrice": 10.00000, "netSale": 20.00000, "totalSale": 20.00000, "total": 22.80000,
      "taxableItems": [ { "taxType": "T1", "amount": 2.80, "subType": "V009", "rate": 14 } ]
    },
    {
      "internalCode": "MILK", "description": "Milk 1L", "itemType": "EGS", "itemCode": "EG-123456789-MILK", "unitType": "EA",
      "quantity": 1, "unitPrice": 20, "commercialDiscountData": [ { "amount": 2, "description": "Promo", "rate": 10 } ],
      "netSale": 18, "totalSale": 20, "total": 20.52,
      "taxableItems": [ { "taxType": "T1", "amount": 2.52, "subType": "V009", "rate": 14 } ]
    }
  ],
  "totalSales": 40.00000,
  "totalCommercialDiscount": 2,
  "netAmount": 38,
  "feesAmount": 0.0,
  "totalAmount": 43.32,
  "taxTotals": [ { "taxType": "T1", "amount": 5.32 } ],
  "paymentMethod": "C",
  "adjustment": 0.0
}`;

const V2_CANONICAL =
  String.raw`"HEADER""DATETIMEISSUED""2026-11-20T06:03:00Z""RECEIPTNUMBER""T01-01-000001""UUID""""PREVIOUSUUID""""CURRENCY""EGP"` +
  String.raw`"DOCUMENTTYPE""RECEIPTTYPE""s""TYPEVERSION""1.2"` +
  String.raw`"SELLER""RIN""123456789""COMPANYTRADENAME""شركة مخازن للتجارة""BRANCHCODE""0""BRANCHADDRESS""COUNTRY""EG""GOVERNATE""القاهرة"` +
  String.raw`"REGIONCITY""مدينة نصر""STREET""عباس العقاد""BUILDINGNUMBER""12""DEVICESERIALNUMBER""MKZ-3F9A0C51D2E47B86""ACTIVITYCODE""4711"` +
  String.raw`"BUYER""TYPE""P"` +
  String.raw`"ITEMDATA""ITEMDATA""INTERNALCODE""BREAD""DESCRIPTION""خبز \"بلدي\"""ITEMTYPE""EGS""ITEMCODE""EG-123456789-BREAD""UNITTYPE""EA"` +
  String.raw`"QUANTITY""2""UNITPRICE""10.00000""NETSALE""20.00000""TOTALSALE""20.00000""TOTAL""22.80000"` +
  String.raw`"TAXABLEITEMS""TAXABLEITEMS""TAXTYPE""T1""AMOUNT""2.80""SUBTYPE""V009""RATE""14"` +
  String.raw`"ITEMDATA""INTERNALCODE""MILK""DESCRIPTION""Milk 1L""ITEMTYPE""EGS""ITEMCODE""EG-123456789-MILK""UNITTYPE""EA"` +
  String.raw`"QUANTITY""1""UNITPRICE""20""COMMERCIALDISCOUNTDATA""COMMERCIALDISCOUNTDATA""AMOUNT""2""DESCRIPTION""Promo""RATE""10"` +
  String.raw`"NETSALE""18""TOTALSALE""20""TOTAL""20.52""TAXABLEITEMS""TAXABLEITEMS""TAXTYPE""T1""AMOUNT""2.52""SUBTYPE""V009""RATE""14"` +
  String.raw`"TOTALSALES""40.00000""TOTALCOMMERCIALDISCOUNT""2""NETAMOUNT""38""FEESAMOUNT""0.0""TOTALAMOUNT""43.32"` +
  String.raw`"TAXTOTALS""TAXTOTALS""TAXTYPE""T1""AMOUNT""5.32""PAYMENTMETHOD""C""ADJUSTMENT""0.0"`;

const BREAD =
  '"buyer":{"type":"P"},"itemData":[{"internalCode":"BREAD","description":"خبز","itemType":"EGS","itemCode":"EG-123456789-BREAD","unitType":"EA","quantity":1,"unitPrice":10,"netSale":10,"totalSale":10,"total":11.4,"taxableItems":[{"taxType":"T1","amount":1.4,"subType":"V009","rate":14}]}],"totalSales":10,"netAmount":10,"totalAmount":11.4,"taxTotals":[{"taxType":"T1","amount":1.4}],"paymentMethod":"C"}';

/** V3: the next sale, chained to V2. */
const V3 = (uuid = ''): string =>
  `{"header":{"dateTimeIssued":"2026-11-20T06:09:00Z","receiptNumber":"T01-01-000002","uuid":"${uuid}","previousUUID":"${V2_UUID}","currency":"EGP"},"documentType":{"receiptType":"s","typeVersion":"1.2"},${SELLER},${BREAD}`;

/** V4: a return of one loaf of V2, next in the chain after V3. */
const V4 = `{"header":{"dateTimeIssued":"2026-11-20T06:15:00Z","receiptNumber":"T01-01-000003","uuid":"","previousUUID":"${V3_UUID}","referenceUUID":"${V2_UUID}","salesIssuedDateTime":"2026-11-20T06:03:00Z","currency":"EGP"},"documentType":{"receiptType":"r","typeVersion":"1.2"},${SELLER},${BREAD}`;

const NAMED_BREAD = BREAD.replaceAll('"buyer":{"type":"P"}', '"buyer":{"type":"P","name":"أحمد علي"}');

/** V5: V3 corrected (a named buyer): a new UUID, the same previousUUID, referenceOldUUID = V3's UUID. */
const V5 = `{"header":{"dateTimeIssued":"2026-11-20T06:09:00Z","receiptNumber":"T01-01-000002","uuid":"","previousUUID":"${V2_UUID}","currency":"EGP","referenceOldUUID":"${V3_UUID}"},"documentType":{"receiptType":"s","typeVersion":"1.2"},${SELLER},${NAMED_BREAD}`;

function thrown(f: () => unknown): unknown {
  try {
    f();
  } catch (e) {
    return e;
  }
  return undefined;
}

function codeOf(f: () => unknown): string | undefined {
  const e = thrown(f);
  return e instanceof EtaJsonError ? e.code : e === undefined ? undefined : String(e);
}

async function rejectionCodeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (e) {
    return e instanceof EtaJsonError ? e.code : String(e);
  }
  return undefined;
}

describe('the canonical form and the UUID (EtaSerializer, EtaReceiptUuid)', () => {
  it('V1: names upper-cased, values quoted as written, arrays prefixed with their name', async () => {
    expect(etaCanonical(V1)).toBe(V1_CANONICAL);
    expect(await etaHash(etaCanonical(V1))).toBe(V1_UUID);
    expect(await etaUuid(V1)).toBe(V1_UUID);
  });

  it('whitespace and the escapes a writer chose do not change the canonical form', () => {
    const pretty = V1.replaceAll(',', ',\n   ').replaceAll(':', ' : ');
    const literal = V1.replaceAll(`${U}0645`, chars(0x645)).replaceAll(String.raw`\/`, '/');
    expect(literal).not.toBe(V1);
    expect(etaCanonical(pretty)).toBe(V1_CANONICAL);
    expect(etaCanonical(literal)).toBe(V1_CANONICAL);
  });

  it('V2: the first receipt of a device hashes with an empty previous UUID and its numbers as written', async () => {
    expect(etaCanonical(V2(), true)).toBe(V2_CANONICAL);
    expect(V2_CANONICAL).toContain('"PREVIOUSUUID"""');
    expect(await etaUuid(V2())).toBe(V2_UUID);

    // The UUID is computed with header.uuid blank: the receipt carrying its own UUID hashes to the same value.
    expect(await etaUuid(V2(V2_UUID))).toBe(V2_UUID);
    expect(await etaUuid(V2('not-the-uuid'))).toBe(V2_UUID);
    expect(etaCanonical(V2(V2_UUID))).not.toBe(etaCanonical(V2()));

    // Values are hashed as written: 10.00000 is not 10, and 0.0 is not 0.
    expect(await etaUuid(V2().replace('"unitPrice": 10.00000', '"unitPrice": 10'))).not.toBe(V2_UUID);
    expect(await etaUuid(V2().replace('"feesAmount": 0.0', '"feesAmount": 0'))).not.toBe(V2_UUID);
  });

  it('V2 sealed: the UUID goes into the header and every other value stays as written', async () => {
    const sealed = await sealEtaReceipt(V2());
    expect(sealed.uuid).toBe(V2_UUID);
    expect(await etaUuid(sealed.json)).toBe(V2_UUID);
    expect(sealed.json).toContain('"unitPrice":10.00000');
    expect(sealed.json).toContain('"feesAmount":0.0');
    expect(sealed.json).toContain(String.raw`"description":"خبز \"بلدي\""`);
    expect((JSON.parse(sealed.json) as { header: { uuid: string } }).header.uuid).toBe(V2_UUID);
    expect(etaCanonical(sealed.json, true)).toBe(V2_CANONICAL);
  });

  it('V3 and V4: sales and returns share one chain and a return names its sale', async () => {
    expect(await etaUuid(V3())).toBe(V3_UUID);
    expect(await etaUuid(V4)).toBe(V4_UUID);
    const canonical = etaCanonical(V4, true);
    expect(canonical).toContain(`"PREVIOUSUUID""${V3_UUID}""REFERENCEUUID""${V2_UUID}"`);
    expect(canonical).toContain('"RECEIPTTYPE""r"');

    // The same content with another previousUUID is another receipt.
    expect(await etaUuid(V4.replaceAll(V3_UUID, V2_UUID))).not.toBe(V4_UUID);
  });

  it('V5: a correction (named buyer, the same previousUUID, referenceOldUUID = V3) has its own UUID', async () => {
    expect(await etaUuid(V5)).toBe(V5_UUID);
    expect(etaCanonical(V5, true)).toContain(`"PREVIOUSUUID""${V2_UUID}""CURRENCY""EGP""REFERENCEOLDUUID""${V3_UUID}"`);
  });

  it.each([
    ['{"header":{"uuid":null}}', TAX_ETA_NULL_VALUE],
    ['{"totalAmount":1e3}', TAX_ETA_NUMBER_FORMAT],
    ['{"totalAmount":1E-2}', TAX_ETA_NUMBER_FORMAT],
    ['{"lines":[[1,2]]}', TAX_ETA_NESTED_ARRAY],
    ['{"rin":"1","RIN":"2"}', TAX_ETA_DUPLICATE_PROPERTY],
    ['{"rin":"1","rin":"1"}', TAX_ETA_DUPLICATE_PROPERTY],
    ['[{"rin":"1"}]', TAX_ETA_JSON_INVALID],
    ['{"rin":"1",}', TAX_ETA_JSON_INVALID],
    ['not json', TAX_ETA_JSON_INVALID],
  ])('refuses %s with %s', (json, code) => {
    expect(codeOf(() => etaCanonical(json))).toBe(code);
  });

  it('names where a refusal is and keeps a blank header.uuid out of the null check', async () => {
    expect(thrown(() => etaCanonical('{"a":{"b":[{"c":null}]}}'))).toMatchObject({ code: TAX_ETA_NULL_VALUE, path: 'a.b[0].c' });
    expect(thrown(() => etaCanonical('{"a":{"Rin":1,"rIN":2}}'))).toMatchObject({ code: TAX_ETA_DUPLICATE_PROPERTY, path: 'a.rIN' });
    expect(thrown(() => etaCanonical('{"a":[1,[2]]}'))).toMatchObject({ code: TAX_ETA_NESTED_ARRAY, path: 'a[1]' });
    expect(thrown(() => etaCanonical('{"a":{"n":2.5e1}}'))).toMatchObject({ code: TAX_ETA_NUMBER_FORMAT, path: 'a.n', value: '2.5e1' });
    expect(await rejectionCodeOf(etaUuid('{"header":{"uuid":null}}'))).toBeUndefined();
    expect(await rejectionCodeOf(etaUuid('{"other":{"uuid":null}}'))).toBe(TAX_ETA_NULL_VALUE);
    // Only header.uuid is blanked: not a nested uuid, nor a uuid in a header array.
    expect(etaCanonical('{"header":{"uuid":"x","a":{"uuid":"y"}},"uuid":"z"}', true)).toBe('"HEADER""UUID""""A""UUID""y""UUID""z"');
    expect(etaCanonical('{"Header":{"UUID":"x"}}', true)).toBe('"HEADER""UUID"""');
    expect(etaCanonical('{"header":[{"uuid":"x"}]}', true)).toBe('"HEADER""HEADER""UUID""x"');
    expect(etaCanonical('{"t":true,"f":false,"e":[],"o":{}}')).toBe('"T""true""F""false""E""O"');
  });

  it.each([
    ['0', true],
    ['-0.5', true],
    ['10.00000', true],
    ['1e3', false],
    ['01', false],
    ['1.', false],
    ['-', false],
    ['', false],
    ['.5', false],
  ])('numbers are plain JSON numbers: %s → %s', (raw, expected) => {
    expect(isEtaPlainNumber(raw)).toBe(expected);
  });

  it('escapes control characters and line separators as Newtonsoft writes them', () => {
    const json = String.raw`{"s":"tab\there ${U}0001 ${U}2029 ${U}0085 /"}`;
    expect(etaCanonical(json)).toBe(String.raw`"S""tab\there ${U}0001 ${U}2029 ${U}0085 /"`);
    // DEL, U+00A0 and a character beyond U+FFFF are written as they are.
    expect(etaCanonical(String.raw`{"s":"\b\f\r${U}001f${U}007f${U}00a0${U}D83D${U}DE00"}`)).toBe(
      `"S""${String.raw`\b\f\r${U}001f`}${chars(0x7f, 0xa0, 0x1f600)}"`,
    );
  });

  it('hashes the UTF-8 bytes into 64 lower-case hex digits', async () => {
    expect(await etaHash('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(await etaHash(chars(0x645))).toBe('988ada1c5b979ec64d5e52f89028403777059b2d2e6fd60f350e44481858aa90');
    expect(isEtaUuid(V1_UUID)).toBe(true);
    expect(isEtaUuid(V1_UUID.toUpperCase())).toBe(true);
    expect(isEtaUuid(V1_UUID.substring(1))).toBe(false);
    expect(isEtaUuid(`${V1_UUID.substring(1)}g`)).toBe(false);
    expect(isEtaUuid(null)).toBe(false);
  });

  it('uses the digest it is given', async () => {
    const calls: number[] = [];
    const fake = (data: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> => {
      calls.push(data.length);
      return Promise.resolve(new Uint8Array([0, 15, 255]).buffer);
    };
    expect(await etaHash('abc', fake)).toBe('000fff');
    expect(await etaUuid('{"header":{"uuid":"x"}}', fake)).toBe('000fff');
    expect(calls).toEqual([3, '"HEADER""UUID"""'.length]);
  });
});

describe('sealing a JSON text (EtaReceiptUuid.Seal(string))', () => {
  it('writes the UUID in its place, or at the end of the header, compactly (checked on .NET 10)', async () => {
    const inPlace = await sealEtaReceipt(String.raw`{"header":{"uuid":"x","a":"${U}0645\/\"<"},"n":10.00000,"m":[1.0,{"q":0.0}],"t":true}`);
    expect(inPlace).toEqual({
      uuid: 'eedd828fe5df8724714d76c2542a87006af2f780595c1536211cb674587f5bff',
      json: `{"header":{"uuid":"eedd828fe5df8724714d76c2542a87006af2f780595c1536211cb674587f5bff","a":"${chars(0x645)}/\\"<"},"n":10.00000,"m":[1.0,{"q":0.0}],"t":true}`,
    });
    const added = await sealEtaReceipt('{ "header" : { "a" : 1 } }');
    expect(added).toEqual({
      uuid: 'fda1d4717fa7595042e16a78b9eba604b99027ccf918a5141befb059b08e3182',
      json: '{"header":{"a":1,"uuid":"fda1d4717fa7595042e16a78b9eba604b99027ccf918a5141befb059b08e3182"}}',
    });
    // As in C#: a header without "uuid" gets it at its end, which adds UUID to the canonical form, so that text no longer hashes to
    // the UUID it carries (EtaReceiptCorrection.Prepare sets uuid "" first). The till seals records, whose header always has one.
    expect(await etaUuid(added.json)).not.toBe(added.uuid);
    const blankFirst = await sealEtaReceipt('{"header":{"a":1,"uuid":""}}');
    expect(await etaUuid(blankFirst.json)).toBe(blankFirst.uuid);
  });

  it('refuses what the canonical form refuses, and a text without a header object', async () => {
    expect(await rejectionCodeOf(sealEtaReceipt('{"a":1e3}'))).toBe(TAX_ETA_NUMBER_FORMAT);
    expect(await rejectionCodeOf(sealEtaReceipt('[]'))).toBe(TAX_ETA_JSON_INVALID);
    expect(await rejectionCodeOf(sealEtaReceipt('{"a":1}'))).toBe(TAX_ETA_REQUIRED);
    expect(await rejectionCodeOf(sealEtaReceipt('{"header":"x"}'))).toBe(TAX_ETA_REQUIRED);
  });
});

describe('the QR (EtaReceiptQr)', () => {
  it('is the portal link with the total and the issuer', async () => {
    // The ETA receipt issuance FAQ's example.
    expect(etaQr('http://invoicing.eta.gov.eg/', V2_UUID, '2022-02-19T02:00Z', '1000.000', '674859545')).toBe(
      `http://invoicing.eta.gov.eg/receipts/search/${V2_UUID}/share/2022-02-19T02:00Z#Total:1000.000,IssuerRIN:674859545`,
    );

    // From a receipt: its uuid, time and total as written.
    expect(etaQrFromJson(etaPortal('Production'), V2(V2_UUID))).toBe(
      `https://invoicing.eta.gov.eg/receipts/search/${V2_UUID}/share/2026-11-20T06:03:00Z#Total:43.32,IssuerRIN:123456789`,
    );
    expect(etaQrFromJson(etaPortal('PreProduction'), V2(V2_UUID))).toMatch(/^https:\/\/preprod\.invoicing\.eta\.gov\.eg\/receipts\/search\//);
    const sealed = await sealEtaReceipt(V2());
    expect(etaQrFromJson(etaPortal('Production'), sealed.json)).toBe(etaQrFromJson(etaPortal('Production'), V2(V2_UUID)));

    // A number total is written plainly; what is missing counts as "".
    expect(etaQr('https://x//', 'u', 't', 43.3, 'r')).toBe('https://x/receipts/search/u/share/t#Total:43.3,IssuerRIN:r');
    expect(etaQrFromJson('https://x', '{"header":{"uuid":1},"totalAmount":"7.0","seller":[]}')).toBe('https://x/receipts/search/1/share/#Total:7.0,IssuerRIN:');
    expect(codeOf(() => etaQrFromJson('https://x', '[]'))).toBe(TAX_ETA_JSON_INVALID);
  });
});

describe('the receipt JSON (EtaReceiptJson)', () => {
  it('writes numbers and times plainly', () => {
    expect([etaNumber(10.0), etaNumber(11.4), etaNumber(0), etaNumber(0.00001), etaNumber(150_000)]).toEqual(['10', '11.4', '0', '0.00001', '150000']);
    expect([plain(1234567.12345), plain(123456789.12), plain(9999999.99999), plain(1e11), plain(1e-7), plain(-2.5), plain(-0)]).toEqual([
      '1234567.12345',
      '123456789.12',
      '9999999.99999',
      '100000000000',
      '0.0000001',
      '-2.5',
      '0',
    ]);
    expect(codeOf(() => etaNumber(Number.NaN))).toBe(TAX_ETA_NUMBER_FORMAT);
    expect(etaTime(new Date('2026-11-20T08:03:00+02:00'))).toBe('2026-11-20T06:03:00Z');
    expect(etaTime(new Date('2026-11-20T06:03:59.999Z'))).toBe('2026-11-20T06:03:59Z');
    expect(etaParseTime('2022-02-19T02:00Z')).toEqual(new Date(Date.UTC(2022, 1, 19, 2, 0, 0)));
    expect(etaParseTime('2026-11-20T06:03:00.5Z')).toEqual(new Date(Date.UTC(2026, 10, 20, 6, 3, 0, 500)));
    expect(etaParseTime('2022-02-19T02:00:00+02:00')).toBeNull();
    expect(etaParseTime('2022-02-30T02:00:00Z')).toBeNull();
    expect(etaParseTime(null)).toBeNull();
    expect(writeEtaReceipt({ header: { uuid: '' } })).toBe('{"header":{"uuid":""}}');
    expect(writeEtaReceipt({ header: { uuid: '' } })).not.toContain('null');
  });

  it('writes the properties in the order of the C# records, whatever the order of the keys, and only theirs', () => {
    const receipt = {
      adjustment: 0,
      paymentMethod: 'C',
      header: { currency: 'EGP', uuid: '', dateTimeIssued: 't', previousUUID: null, receiptNumber: undefined },
      seller: { activityCode: '4711', branchAddress: { street: 's', country: 'EG' }, rin: '1', unknown: 'x' } as EtaReceiptSeller,
      itemData: [{ taxableItems: [], quantity: 1, commercialDiscountData: [{ description: 'd', amount: 1.5 }] }],
      taxTotals: [],
    } satisfies EtaReceipt;
    expect(writeEtaReceipt(receipt)).toBe(
      '{"header":{"dateTimeIssued":"t","uuid":"","currency":"EGP"},"seller":{"rin":"1","branchAddress":{"country":"EG","street":"s"},"activityCode":"4711"},' +
        '"itemData":[{"quantity":1,"commercialDiscountData":[{"amount":1.5,"description":"d"}],"taxableItems":[]}],"taxTotals":[],"paymentMethod":"C","adjustment":0}',
    );
  });

  it('knows the receipt types and payment methods', () => {
    expect(ETA_RECEIPT_TYPES).toEqual({ sale: 's', return: 'r', version: '1.2', buyerBusiness: 'B', buyerPerson: 'P', buyerForeigner: 'F' });
    expect(ETA_PAYMENT_METHODS).toEqual({ Cash: 'C', Card: 'V', Other: 'O' });
    expect([etaPaymentMethod('cash'), etaPaymentMethod('CARD'), etaPaymentMethod('Other'), etaPaymentMethod('voucher')]).toEqual(['C', 'V', 'O', undefined]);
    expect(isEtaReturn({ documentType: { receiptType: 'r' } })).toBe(true);
    expect(isEtaReturn({ documentType: { receiptType: 's' } })).toBe(false);
    expect(isEtaReturn({})).toBe(false);
  });
});

// The till's builder: the same input as the C# test A_built_receipt_and_its_return_are_written_and_sealed_to_the_texts_the_till_port_asserts
// (EtaReceiptTests.cs), whose literals come from a run of EtaReceiptBuilder.Build, EtaReceiptJson.Write and EtaReceiptUuid.Seal on .NET 10.

const BUILT_SELLER =
  ',"seller":{"rin":"123456789","companyTradeName":"شركة مخازن للتجارة","branchCode":"0","branchAddress":{"country":"EG","governate":"القاهرة","regionCity":"مدينة نصر","street":"عباس العقاد","buildingNumber":"12"}' +
  ',"deviceSerialNumber":"MKZ-3F9A0C51D2E47B86","activityCode":"4711"},"buyer":{"type":"P"}';

const BUILT_SALE_JSON =
  '{"header":{"dateTimeIssued":"2026-11-20T06:03:00Z","receiptNumber":"T01-01-000001","uuid":"","previousUUID":"","currency":"EGP"},"documentType":{"receiptType":"s","typeVersion":"1.2"}' +
  BUILT_SELLER +
  ',"itemData":[{"internalCode":"ITEM0","description":"صنف 0","itemType":"EGS","itemCode":"EG-123456789-ITEM0","unitType":"EA","quantity":2,"unitPrice":10,"netSale":20,"totalSale":20,"total":22.8' +
  ',"taxableItems":[{"taxType":"T1","amount":2.8,"subType":"V009","rate":14}]}' +
  ',{"internalCode":"ITEM1","description":"صنف 1","itemType":"EGS","itemCode":"EG-123456789-ITEM1","unitType":"EA","quantity":3,"unitPrice":6.35965,"netSale":17.17105,"totalSale":19.07895,"total":19.57105' +
  ',"commercialDiscountData":[{"amount":1.9079,"description":"Discount"}],"taxableItems":[{"taxType":"T1","amount":2.4,"subType":"V009","rate":14}]}]' +
  ',"totalSales":39.07895,"totalCommercialDiscount":1.9079,"netAmount":37.17105,"feesAmount":0,"totalAmount":42.37105' +
  ',"taxTotals":[{"taxType":"T1","amount":5.2}],"paymentMethod":"C","adjustment":0}';

const BUILT_SALE_UUID = '56fe25ccf7527f0dd3750a560836448949e8668e42f2343c1c104df041864d3c';

const BUILT_RETURN_JSON =
  `{"header":{"dateTimeIssued":"2026-11-20T06:09:00Z","receiptNumber":"T01-01-000002","uuid":"","previousUUID":"${BUILT_SALE_UUID}","referenceUUID":"${BUILT_SALE_UUID}","salesIssuedDateTime":"2026-11-20T06:03:00Z","currency":"EGP"}` +
  ',"documentType":{"receiptType":"r","typeVersion":"1.2"}' +
  BUILT_SELLER +
  ',"itemData":[{"internalCode":"ITEM1","description":"صنف 1","itemType":"EGS","itemCode":"EG-123456789-ITEM1","unitType":"EA","quantity":1,"unitPrice":5.723333,"netSale":5.72333,"totalSale":5.72333,"total":6.52333' +
  ',"taxableItems":[{"taxType":"T1","amount":0.8,"subType":"V009","rate":14}]}]' +
  ',"totalSales":5.72333,"netAmount":5.72333,"feesAmount":0,"totalAmount":6.52333,"taxTotals":[{"taxType":"T1","amount":0.8}],"paymentMethod":"C","adjustment":0}';

const BUILT_RETURN_UUID = '601699faf10d96de2a7b1731449ae75f5aa4aa8bdd586b167a892cd5588deaf0';

const VAT14: TaxCodeSnapshot = {
  id: '00000000-0000-4000-8000-000000000014',
  code: 'VAT14',
  kind: 'Vat',
  compoundBase: true,
  calculationOrder: 100,
  authorityTaxType: 'T1',
  authoritySubtype: 'V009',
  outputPurpose: 'outputVat',
  inputPurpose: 'inputVat',
};

/** The seller of V2 (EtaReceiptJson.Read(V2()).Seller in the C# test). */
const BUILT_SELLER_DATA: EtaReceiptSeller = {
  rin: '123456789',
  companyTradeName: 'شركة مخازن للتجارة',
  branchCode: '0',
  branchAddress: { country: 'EG', governate: 'القاهرة', regionCity: 'مدينة نصر', street: 'عباس العقاد', buildingNumber: '12' },
  deviceSerialNumber: 'MKZ-3F9A0C51D2E47B86',
  activityCode: '4711',
};

const identity = (i: number): EtaReceiptLineIdentity => ({
  internalCode: `ITEM${i}`,
  description: `صنف ${i}`,
  itemType: 'EGS',
  itemCode: `EG-123456789-ITEM${i}`,
  unitType: 'EA',
});

describe('the till builds the receipt from its tax calculation (EtaReceiptBuilder.Build)', () => {
  const rules = taxRoundingRulesFor('EG');
  // Two lines at tax-inclusive shelf prices, the second with a 10% discount (VAT 14%, T1/V009, ETA rounding).
  const taxes = calculateTaxes({
    rules,
    pricesIncludeTax: true,
    lines: [
      { quantity: 2, unitPrice: 11.4, discountPercent: null, taxes: [{ code: VAT14, rate: 14 }] },
      { quantity: 3, unitPrice: 7.25, discountPercent: 10, taxes: [{ code: VAT14, rate: 14 }] },
    ],
  });
  const sale = buildEtaReceipt(
    { dateTimeIssued: etaTime(new Date('2026-11-20T08:03:00+02:00')), receiptNumber: 'T01-01-000001', uuid: '', previousUUID: '', currency: 'EGP' },
    { receiptType: ETA_RECEIPT_TYPES.sale, typeVersion: ETA_RECEIPT_TYPES.version },
    BUILT_SELLER_DATA,
    { type: ETA_RECEIPT_TYPES.buyerPerson },
    taxes.lines.map((_, i) => identity(i)),
    taxes,
    'C',
  );

  it('writes and seals a sale byte for byte as the C# does', async () => {
    expect(writeEtaReceipt(sale)).toBe(BUILT_SALE_JSON);
    const sealed = await sealEtaReceipt(sale);
    expect(sealed.uuid).toBe(BUILT_SALE_UUID);
    expect(await etaUuid(BUILT_SALE_JSON)).toBe(BUILT_SALE_UUID);
    expect(sealed.json).toBe(BUILT_SALE_JSON.replace('"uuid":""', `"uuid":"${BUILT_SALE_UUID}"`));
    expect(await etaUuid(sealed.json)).toBe(sealed.uuid);
    expect(etaQrFromJson(etaPortal('PreProduction'), sealed.json)).toBe(
      `https://preprod.invoicing.eta.gov.eg/receipts/search/${BUILT_SALE_UUID}/share/2026-11-20T06:03:00Z#Total:42.37105,IssuerRIN:123456789`,
    );
    // Sealing does not change the receipt it is given.
    expect(sale.header?.uuid).toBe('');
  });

  it('writes and seals its return as the till returns it (the sale line posting net per unit, before tax, chained and referenced)', async () => {
    const sealed = await sealEtaReceipt(sale);
    const line = taxes.lines[1];
    const credited = calculateTaxes({
      rules,
      pricesIncludeTax: false,
      lines: [{ quantity: 1, unitPrice: round(div(line.postingNet, line.quantity), 6), taxes: [{ code: VAT14, rate: 14 }] }],
    });
    const refund = buildEtaReceipt(
      {
        dateTimeIssued: '2026-11-20T06:09:00Z',
        receiptNumber: 'T01-01-000002',
        uuid: '',
        previousUUID: sealed.uuid,
        referenceUUID: sealed.uuid,
        salesIssuedDateTime: '2026-11-20T06:03:00Z',
        currency: 'EGP',
      },
      { receiptType: ETA_RECEIPT_TYPES.return, typeVersion: ETA_RECEIPT_TYPES.version },
      BUILT_SELLER_DATA,
      { type: ETA_RECEIPT_TYPES.buyerPerson },
      [identity(1)],
      credited,
      'C',
    );
    expect(writeEtaReceipt(refund)).toBe(BUILT_RETURN_JSON);
    expect((await sealEtaReceipt(refund)).uuid).toBe(BUILT_RETURN_UUID);
  });

  it('carries the items discount, the value difference, the extra discount and leaves out taxes without an ETA type', () => {
    const other: TaxCodeSnapshot = { code: 'LOCAL', kind: 'Other', calculationOrder: 200, rateKind: 'AmountPerUnit' };
    const table: TaxCodeSnapshot = { code: 'T3', kind: 'Other', calculationOrder: 50, rateKind: 'AmountPerUnit', authorityTaxType: 'T3', authoritySubtype: null };
    const calc = calculateTaxes({
      rules,
      lines: [{ quantity: 2, unitPrice: 50, itemsDiscount: 3, valueDifference: 4, taxes: [{ code: VAT14, rate: 14 }, { code: other, rate: 1 }, { code: table, rate: 2 }] }],
      extraDiscount: 5,
    });
    const r = buildEtaReceipt({}, {}, {}, {}, [identity(0)], calc, 'V');
    const item = r.itemData?.[0];
    expect(item?.itemDiscountData).toEqual([{ amount: 3, description: 'Discount' }]);
    expect(item?.valueDifference).toBe(4);
    expect(item?.commercialDiscountData).toBeNull();
    expect(item?.taxableItems?.map((t) => [t.taxType, t.subType, t.rate])).toEqual([
      ['T3', '', null],
      ['T1', 'V009', 14],
    ]);
    expect(r.extraReceiptDiscountData).toEqual([{ amount: 5, description: 'Discount' }]);
    expect(r.totalItemsDiscount).toBe(3);
    expect(r.totalCommercialDiscount).toBeNull();
    expect(r.totalAmount).toBe(calc.authorityTotal);
    expect(r.taxTotals).toEqual(calc.authorityTotals.map((t) => ({ taxType: t.taxType, amount: t.amount })));
    expect(r.paymentMethod).toBe('V');
  });

  it('needs one identity per line', () => {
    const error = thrown(() => buildEtaReceipt({}, {}, {}, {}, [], taxes, 'C'));
    expect(error).toBeInstanceOf(TaxCalculationError);
    expect(error).toMatchObject({ field: 'lines', code: TAX_INVALID_LINE });
  });
});

describe('deadlines (EtaReceiptDeadlines)', () => {
  const issued = new Date(Date.UTC(2026, 10, 20, 6, 3, 0));
  const hours = (h: number): Date => new Date(issued.getTime() + h * 3_600_000);

  it('a receipt is due 24 hours after it was issued and a correction 96', () => {
    expect(etaSubmitBy(issued)).toEqual(hours(24));
    expect(etaCorrectBy(issued)).toEqual(hours(96));
    expect(etaIsLate(issued, hours(24))).toBe(false);
    expect(etaIsLate(issued, new Date(hours(24).getTime() + 1000))).toBe(true);
    expect(etaLateRequestCovers(issued, hours(30 * 24))).toBe(true);
    expect(etaLateRequestCovers(issued, new Date(hours(30 * 24).getTime() + 60_000))).toBe(false);
    expect(etaIsAhead(new Date(issued.getTime() + 5 * 60_000), issued)).toBe(false);
    expect(etaIsAhead(new Date(issued.getTime() + 6 * 60_000), issued)).toBe(true);
  });

  it.each([
    [0, 0],
    [11.99, 0],
    [12, 12],
    [19.99, 12],
    [20, 20],
    [23.99, 20],
    [24, 24],
    [100, 24],
  ])('the till warns at 12 and 20 hours and when the deadline passes: %s h → %s', (h, level) => {
    expect(etaAlertLevel(issued, hours(h))).toBe(level);
  });
});
