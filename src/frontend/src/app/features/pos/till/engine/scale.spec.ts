import { describe, expect, it } from 'vitest';
import type { ScaleBarcodeFormatInfo } from '../../../../core/api/api-pos.types';
import { buildScaleBarcode, isValidGs1, isValidScaleFormat, parseScaleBarcode, scaleLine, ScaleFormatError } from './scale';

// The parity proof of the port: the scale-label cases of the server's InventoryRulesTests.cs and PosRulesTests.cs (UnitTests).

function format(code: string, prefix: string, itemCodeLength: number, valueKind: 'Weight' | 'Price', valueLength: number, valueDecimals: number): ScaleBarcodeFormatInfo {
  return {
    id: `00000000-0000-4000-8000-0000000000${code === 'W' ? '01' : '02'}`,
    code,
    nameAr: code,
    nameEn: code,
    prefix,
    itemCodeLength,
    valueKind,
    valueLength,
    valueDecimals,
    hasCheckDigit: true,
    totalLength: 13,
    weightUnitCode: 'KG',
    isActive: true,
  };
}

/** The label with its last digit misread. */
const misread = (label: string): string => label.slice(0, -1) + String.fromCharCode(48 + ((label.charCodeAt(label.length - 1) - 48 + 1) % 10));

describe('scale labels (InventoryRulesTests)', () => {
  const Weight = format('W', '2', 6, 'Weight', 5, 3);
  const Price = format('P', '29', 4, 'Price', 6, 2);

  it('gives the item code and the weight or the price', () => {
    const label = buildScaleBarcode(Weight, '12345', 1.234);
    expect(label.length).toBe(13);
    expect(label.startsWith('201234501234')).toBe(true);
    expect(isValidGs1(label)).toBe(true);
    const reading = parseScaleBarcode(label, [Weight, Price]);
    expect(reading).toEqual({ formatCode: 'W', itemCode: '012345', valueKind: 'Weight', value: 1.234, weightUnitCode: 'KG' });

    // The longer prefix wins: 29 is the price format.
    const priced = buildScaleBarcode(Price, '0042', 37.5);
    const price = parseScaleBarcode(priced, [Weight, Price]);
    expect([price?.valueKind, price?.itemCode, price?.value]).toEqual(['Price', '0042', 37.5]);

    // A misread digit fails the check digit; a normal EAN or another length is not a scale label.
    expect(parseScaleBarcode(misread(label), [Weight])).toBeNull();
    expect(parseScaleBarcode('6221234567897', [Weight])).toBeNull();
    expect(parseScaleBarcode('212345', [Weight])).toBeNull();
    expect(isValidScaleFormat({ ...Weight, valueLength: 4 })).toBe(false);
    // Arabic-Indic digits.
    expect(parseScaleBarcode([...label].map((c) => String.fromCharCode(0x0660 + c.charCodeAt(0) - 48)).join(''), [Weight])).not.toBeNull();
  });

  it('reads Eastern Arabic-Indic digits and spaces as the server normalizes them, and skips inactive formats', () => {
    const label = buildScaleBarcode(Weight, '12345', 1.234);
    const eastern = [...label].map((c) => String.fromCharCode(0x06f0 + c.charCodeAt(0) - 48)).join('');
    expect(parseScaleBarcode(` ${eastern.slice(0, 6)} ${eastern.slice(6)} `, [Weight])?.value).toBe(1.234);
    expect(parseScaleBarcode(label, [{ ...Weight, isActive: false }])).toBeNull();
    expect(parseScaleBarcode('', [Weight])).toBeNull();
    expect(parseScaleBarcode(null, [Weight])).toBeNull();
    expect(() => buildScaleBarcode(Weight, '1234567', 1)).toThrow(ScaleFormatError);
    expect(() => buildScaleBarcode(Weight, '1', 100)).toThrow(ScaleFormatError);
  });
});

describe('scale lines (PosRulesTests)', () => {
  it('sells the weight of a weight label and the weight a price label buys', () => {
    const weight = format('W', '21', 5, 'Weight', 5, 3);
    const price = format('P', '22', 5, 'Price', 5, 2);
    const label = buildScaleBarcode(weight, '123', 1.255);
    const w = parseScaleBarcode(label, [weight, price]);
    expect([w?.valueKind, w?.itemCode, w?.value]).toEqual(['Weight', '00123', 1.255]);
    expect(scaleLine(false, w?.value ?? 0, 80)).toEqual({ quantity: 1.255, amount: 100.4 });

    const priced = buildScaleBarcode(price, '123', 47.5);
    const p = parseScaleBarcode(priced, [weight, price]);
    expect([p?.valueKind, p?.value]).toEqual(['Price', 47.5]);
    expect(scaleLine(true, p?.value ?? 0, 80)).toEqual({ quantity: 0.594, amount: 47.5 });

    // A misread label (bad check digit) is not read at a wrong weight.
    expect(parseScaleBarcode(misread(label), [weight])).toBeNull();
    expect(scaleLine(false, 1, 0)).toEqual({ quantity: 0, amount: 0 });
  });

  it('rounds the quantity and the amount half away from zero at their decimals', () => {
    // 1.005 kg × 10.5 = 10.5525 → 10.55; a 10.00 label at 3.00/kg buys 3.333… → 3.333; 2.0005 → 2.001 at 3 decimals.
    expect(scaleLine(false, 1.005, 10.5)).toEqual({ quantity: 1.005, amount: 10.55 });
    expect(scaleLine(true, 10, 3)).toEqual({ quantity: 3.333, amount: 10 });
    expect(scaleLine(true, 4.001, 2)).toEqual({ quantity: 2.001, amount: 4.001 });
    expect(scaleLine(false, 0.125, 1, 3, 2)).toEqual({ quantity: 0.125, amount: 0.13 });
  });
});
