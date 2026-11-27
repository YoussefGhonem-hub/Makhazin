import { describe, expect, it } from 'vitest';
import { ZatcaQrError, decodeZatcaQr, zatcaAmount, zatcaQr, zatcaQrOf, zatcaTimestamp } from './zatca';

// The vectors of the server's tests (UnitTests/TaxRulesTests.cs, ZATCA's guideline example and an Arabic seller name).
describe('the ZATCA Phase 1 QR', () => {
  it("matches the guideline's example", () => {
    expect(zatcaQr('Ahmed Mohamed AL Ahmady', '301121971500003', '2022-03-13T14:40:40Z', '1108.90', '144.9')).toBe(
      'ARdBaG1lZCBNb2hhbWVkIEFMIEFobWFkeQIPMzAxMTIxOTcxNTAwMDAzAxQyMDIyLTAzLTEzVDE0OjQwOjQwWgQHMTEwOC45MAUFMTQ0Ljk=',
    );
  });

  it('carries an Arabic name as UTF-8 and decodes back; times are written in UTC', () => {
    const seller = 'شركة توريد التكنولوجيا بأقصى سرعة المحدودة | Maximum Speed Tech Supply LTD';
    const payload = zatcaQrOf(seller, '399999999900003', '2022-08-17T17:41:08Z', 231.15, 30.15);
    expect(decodeZatcaQr(payload)).toEqual({ 1: seller, 2: '399999999900003', 3: '2022-08-17T17:41:08Z', 4: '231.15', 5: '30.15' });
    expect(atob(payload).charCodeAt(1)).toBe(new TextEncoder().encode(seller).length);
    expect(zatcaTimestamp('2022-08-17T17:41:08+03:00')).toBe('2022-08-17T14:41:08Z');
    expect(zatcaTimestamp('2022-08-17T14:41:08.512Z')).toBe('2022-08-17T14:41:08Z');
  });

  it('writes amounts with two decimals and refuses a value over 255 bytes', () => {
    expect(zatcaAmount(114)).toBe('114.00');
    expect(zatcaAmount(0.005)).toBe('0.01');
    expect(zatcaAmount(14.999)).toBe('15.00');
    expect(() => zatcaQr('x'.repeat(256), '3', 't', '1', '1')).toThrow(ZatcaQrError);
  });
});
