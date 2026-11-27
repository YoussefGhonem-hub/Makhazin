import { compatibleSuggestions, matchChoice } from './reconciliation-model';

describe('bank reconciliation', () => {
  it('matches the two sides when they add up the same', () => {
    expect(matchChoice([{ amount: 15000 }], [{ amount: 10000 }, { amount: 5000 }]).balanced).toBe(true);
    const off = matchChoice([{ amount: -2500 }], [{ amount: -2450 }]);
    expect(off.balanced).toBe(false);
    expect(off.difference).toBe(-50);
  });

  it('matches one side alone only when it cancels out', () => {
    expect(matchChoice([], [{ amount: 3000 }, { amount: -3000 }]).balanced).toBe(true);
    expect(matchChoice([{ amount: 3000 }], []).balanced).toBe(false);
    expect(matchChoice([], []).balanced).toBe(false);
  });

  it('adds money without float noise', () => {
    expect(matchChoice([{ amount: 0.1 }, { amount: 0.2 }], [{ amount: 0.3 }]).balanced).toBe(true);
  });

  it('takes each line once from the suggestions, the best first', () => {
    const chosen = compatibleSuggestions([
      { statementLineId: 's1', ledgerLineId: 'b1', score: 70 },
      { statementLineId: 's1', ledgerLineId: 'b2', score: 95 },
      { statementLineId: 's2', ledgerLineId: 'b2', score: 80 },
      { statementLineId: 's2', ledgerLineId: 'b3', score: 60 },
    ]);
    expect(chosen.map((c) => `${c.statementLineId}-${c.ledgerLineId}`)).toEqual(['s1-b2', 's2-b3']);
  });
});
