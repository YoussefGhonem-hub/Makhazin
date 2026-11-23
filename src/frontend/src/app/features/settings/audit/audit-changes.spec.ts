import { fieldLabel, parseChanges } from './audit-changes';

describe('audit changes (the interceptor\'s {"Field": {"old", "new"}} JSON)', () => {
  it('lists each field with before and after, business fields first', () => {
    const rows = parseChanges(
      JSON.stringify({
        UpdatedAt: { old: null, new: '2026-11-22T10:00:00Z' },
        Name: { old: 'A4', new: 'A4 wide' },
        IsDefault: { old: true, new: false },
        Paper: { new: 2 },
        Notes: { old: 'x', new: null },
        Same: { old: null, new: null },
      }),
    );
    expect(rows.map((r) => r.field)).toEqual(['IsDefault', 'Name', 'Notes', 'Paper', 'Same', 'UpdatedAt']);
    expect(rows.find((r) => r.field === 'Name')).toEqual({ field: 'Name', before: 'A4', after: 'A4 wide', kind: 'changed' });
    expect(rows.find((r) => r.field === 'IsDefault')).toMatchObject({ before: 'true', after: 'false' });
    expect(rows.find((r) => r.field === 'Paper')).toMatchObject({ before: null, after: '2', kind: 'set' });
    expect(rows.find((r) => r.field === 'Notes')).toMatchObject({ kind: 'cleared' });
    expect(rows.find((r) => r.field === 'Same')).toMatchObject({ kind: 'same' });
  });

  it('keeps nested values readable and survives text that is not JSON', () => {
    expect(parseChanges('{"Options":{"new":{"showLogo":true}}}')[0].after).toBe('{"showLogo":true}');
    expect(parseChanges('not json')).toEqual([{ field: 'changes', before: null, after: 'not json', kind: 'set' }]);
    expect(parseChanges(null)).toEqual([]);
  });

  it('reads field names as words', () => {
    expect(fieldLabel('CompanyId')).toBe('Company id');
    expect(fieldLabel('ShowAmountInWords')).toBe('Show amount in words');
  });
});
