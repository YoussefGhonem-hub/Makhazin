import { patternProblems, previewNumber } from './number-preview';

describe('number series preview (as core/Application/Numbering.cs builds numbers)', () => {
  const date = new Date(2026, 10, 22);

  it('fills every token', () => {
    expect(
      previewNumber('{PREFIX}-{COMPANY}-{BRANCH}-{DEVICE}-{YYYY}-{YY}{MM}-{SEQ}', {
        prefix: 'SR',
        padding: 5,
        date,
        sequence: 42,
        companyCode: 'ALNOOR',
        branchCode: 'CAI-01',
        deviceCode: 'POS1',
      }),
    ).toBe('SR-ALNOOR-CAI-01-POS1-2026-2611-00042');
  });

  it('pads the counter to 1–12 digits and leaves unknown scopes empty', () => {
    expect(previewNumber('{PREFIX}{SEQ}', { prefix: 'INV', padding: 0, date, sequence: 7 })).toBe('INV7');
    expect(previewNumber('{SEQ}', { prefix: '', padding: 40, date, sequence: 7 })).toBe('000000000007');
    expect(previewNumber('{BRANCH}/{SEQ}', { prefix: '', padding: 3, date, sequence: 1 })).toBe('/001');
  });

  it('reads {YYYY} before {YY} and pads single-digit months', () => {
    expect(previewNumber('{YY}-{YYYY}-{MM}', { prefix: '', padding: 1, date: new Date(2031, 0, 5), sequence: 1 })).toBe('31-2031-01');
  });

  it('needs {SEQ} and flags tokens the server does not know', () => {
    expect(patternProblems('{PREFIX}-{YYYY}-{SEQ}')).toEqual([]);
    expect(patternProblems('{PREFIX}-{YYYY}')).toEqual([{ code: 'PATTERN_NEEDS_SEQ' }]);
    expect(patternProblems('{prefix}-{SEQ}-{DAY}')).toEqual([
      { code: 'UNKNOWN_TOKEN', token: '{prefix}' },
      { code: 'UNKNOWN_TOKEN', token: '{DAY}' },
    ]);
  });
});
