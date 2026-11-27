import { allocate, basisOf, spread } from './allocation';

const targets = [
  { value: 6000, quantity: 100, weight: 50, volume: 2, manual: 300 },
  { value: 3000, quantity: 50, weight: 100, volume: 1, manual: 200.5 },
  { value: 1000, quantity: 50, weight: 0, volume: 1, manual: 0 },
];

describe('landed cost allocation', () => {
  it('spreads by largest remainder so the shares add up to the amount exactly', () => {
    expect(spread(100, [1, 1, 1])).toEqual([33.34, 33.33, 33.33]);
    expect(spread(10, [2, 1])).toEqual([6.67, 3.33]);
    const shares = spread(1000.01, [6000, 3000, 1000]);
    expect(shares).toEqual([600.01, 300, 100]);
    expect(Number(shares.reduce((s, x) => s + x, 0).toFixed(2))).toBe(1000.01);
  });

  it('keeps the sign of a negative amount and the currency decimals', () => {
    expect(spread(-10, [1, 1, 1])).toEqual([-3.34, -3.33, -3.33]);
    expect(spread(1, [1, 2], 3)).toEqual([0.333, 0.667]);
    expect(spread(5, [1, 1], 0)).toEqual([3, 2]);
  });

  it('weighs each target by the chosen method', () => {
    expect(basisOf(targets, 'Value')).toEqual([6000, 3000, 1000]);
    expect(basisOf(targets, 'Quantity')).toEqual([100, 50, 50]);
    expect(basisOf(targets, 'Weight')).toEqual([50, 100, 0]);
    expect(basisOf(targets, 'Volume')).toEqual([2, 1, 1]);
  });

  it('allocates by value, quantity and weight like posting does', () => {
    expect(allocate(500, targets, 'Value')).toEqual({ shares: [300, 150, 50], problem: null });
    expect(allocate(500, targets, 'Quantity')).toEqual({ shares: [250, 125, 125], problem: null });
    expect(allocate(300, targets, 'Weight')).toEqual({ shares: [100, 200, 0], problem: null });
  });

  it('refuses what the server refuses: no targets, a zero basis, manual amounts that miss the total', () => {
    expect(allocate(100, [], 'Value').problem).toBe('targets');
    expect(allocate(100, targets.map((t) => ({ ...t, weight: 0 })), 'Weight').problem).toBe('basisZero');
    expect(allocate(500.5, targets, 'Manual')).toEqual({ shares: [300, 200.5, 0], problem: null });
    expect(allocate(500, targets, 'Manual').problem).toBe('manualTotal');
    expect(allocate(300, [{ ...targets[0], manual: null }], 'Manual').problem).toBe('manualTotal');
  });
});
