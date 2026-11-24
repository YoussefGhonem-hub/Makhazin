import { currencyDecimals, formatAmount, formatMoney, formatQuantity, formatRate, registerCurrencyDecimals, roundTo } from './format';

describe('amounts and quantities (PHASES §3.3)', () => {
  it('rounds half away from zero, exactly for decimal inputs', () => {
    expect(roundTo(1.005, 2)).toBe(1.01);
    expect(roundTo(2.675, 2)).toBe(2.68);
    expect(roundTo(-1.005, 2)).toBe(-1.01);
    expect(roundTo(10.4999, 2)).toBe(10.5);
    expect(roundTo(5, 3)).toBe(5);
    expect(roundTo(1e-7, 2)).toBe(0);
  });

  it("uses each currency's decimals: 2 by default, 3 for the dinars, 0 for the yen", () => {
    expect(currencyDecimals('EGP')).toBe(2);
    expect(currencyDecimals('SAR')).toBe(2);
    expect(currencyDecimals('KWD')).toBe(3);
    expect(currencyDecimals('JPY')).toBe(0);
    expect(currencyDecimals(null)).toBe(2);
    expect(formatMoney(1250.5, 'KWD', 'en', 'Western')).toBe('KWD 1,250.500');
    expect(formatMoney(1250.5, 'EGP', 'ar', 'Western')).toBe('1,250.50 ج.م');
    expect(formatAmount(1250.5, 'JPY', 'en', 'Western')).toBe('1,251');
  });

  it("learns the tenant's currencies from the API list", () => {
    registerCurrencyDecimals([{ code: 'xts', decimals: 4 }, { code: 'BAD', decimals: 12 }]);
    expect(currencyDecimals('XTS')).toBe(4);
    expect(currencyDecimals('BAD')).toBe(2);
  });

  it('writes quantities without trailing zeros, at most 6 decimals (or the unit’s)', () => {
    expect(formatQuantity(12, 'en', 'Western')).toBe('12');
    expect(formatQuantity(2.5, 'en', 'Western')).toBe('2.5');
    expect(formatQuantity(0.125, 'en', 'Western')).toBe('0.125');
    expect(formatQuantity(1.1234567, 'en', 'Western')).toBe('1.123457');
    expect(formatQuantity(1.2345, 'en', 'Western', 3)).toBe('1.235');
    expect(formatQuantity(1500, 'ar', 'ArabicIndic')).not.toMatch(/[0-9]/);
  });

  it('writes exchange rates with up to 8 decimals and no grouping', () => {
    expect(formatRate(48.75, 'en', 'Western')).toBe('48.75');
    expect(formatRate(1234.5, 'en', 'Western')).toBe('1234.5');
    expect(formatRate(0.020512821, 'en', 'Western')).toBe('0.02051282');
  });
});
