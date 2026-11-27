import { setChanges, toggleAllow, toggleDeny, toggleRow, type MatrixSelection } from './matrix-rules';

const resources = [
  { key: 'sa.invoices', actions: ['View', 'Create', 'Post'] },
  { key: 'reports.sales', actions: ['Export'] },
];

function selection(allows: string[] = [], denies: string[] = []): MatrixSelection {
  return { allows: new Set(allows), denies: new Set(denies) };
}

describe('the permission matrix: allows', () => {
  it('turns View on with any other action, and clearing View clears the screen', () => {
    const on = toggleAllow(selection(), resources, 'sa.invoices.post', true);
    expect([...on.allows].sort()).toEqual(['sa.invoices.post', 'sa.invoices.view']);
    const off = toggleAllow(selection(['sa.invoices.view', 'sa.invoices.create', 'sa.invoices.post']), resources, 'sa.invoices.view', false);
    expect([...off.allows]).toEqual([]);
  });

  it('does not add View to a screen that has none', () => {
    expect([...toggleAllow(selection(), resources, 'reports.sales.export', true).allows]).toEqual(['reports.sales.export']);
  });

  it('cannot allow a denied cell, and does not turn on a denied View', () => {
    const denied = selection([], ['sa.invoices.create']);
    expect(toggleAllow(denied, resources, 'sa.invoices.create', true)).toBe(denied);
    const viewDenied = toggleAllow(selection([], ['sa.invoices.view']), resources, 'sa.invoices.post', true);
    expect([...viewDenied.allows]).toEqual(['sa.invoices.post']);
  });
});

describe('the permission matrix: explicit denies', () => {
  it('a deny drops the same allow; lifting it does not bring the allow back', () => {
    const denied = toggleDeny(selection(['sa.invoices.view', 'sa.invoices.post']), 'sa.invoices.post', true);
    expect([...denied.allows]).toEqual(['sa.invoices.view']);
    expect([...denied.denies]).toEqual(['sa.invoices.post']);
    const lifted = toggleDeny(denied, 'sa.invoices.post', false);
    expect([...lifted.denies]).toEqual([]);
    expect([...lifted.allows]).toEqual(['sa.invoices.view']);
  });

  it('the row toggle allows every action except the denied ones, or denies them all', () => {
    const allowed = toggleRow(selection([], ['sa.invoices.post']), resources[0], 'allow', true);
    expect([...allowed.allows].sort()).toEqual(['sa.invoices.create', 'sa.invoices.view']);
    const denied = toggleRow(selection(['sa.invoices.view']), resources[0], 'deny', true);
    expect([...denied.denies].sort()).toEqual(['sa.invoices.create', 'sa.invoices.post', 'sa.invoices.view']);
    expect([...denied.allows]).toEqual([]);
    expect([...toggleRow(denied, resources[0], 'deny', false).denies]).toEqual([]);
  });

  it('counts the changes for the save bar', () => {
    expect(setChanges(new Set(['a', 'b']), new Set(['b', 'c', 'd']))).toBe(3);
    expect(setChanges(new Set(['a']), new Set(['a']))).toBe(0);
  });
});
