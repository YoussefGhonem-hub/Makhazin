import { keyFromLabel, FIELD_KEY } from './custom-fields/custom-fields.page';
import { PRINT_CATALOGS, chosenKeys, toSavedKeys } from './print-templates/print-fields';
import { termKeys } from './terminology/terminology.page';

describe('custom field keys', () => {
  it('suggests a key from the English label that the server accepts', () => {
    expect(keyFromLabel('PO number')).toBe('poNumber');
    expect(keyFromLabel('  Customer   tier (VIP) ')).toBe('customerTierVip');
    expect(keyFromLabel('2nd phone')).toBe('ndPhone');
    expect(keyFromLabel('رقم')).toBe('');
    for (const label of ['PO number', 'Customer tier', 'a'.repeat(60)]) expect(FIELD_KEY.test(keyFromLabel(label))).toBe(true);
  });
});

describe('print template fields', () => {
  const columns = PRINT_CATALOGS['samples.request'].columns;

  it('treats an empty saved list as every field in the model order', () => {
    expect(chosenKeys([], columns)).toEqual(['line', 'description', 'quantity', 'price', 'discount', 'total']);
    expect(chosenKeys(['total', 'gone', 'line'], columns)).toEqual(['total', 'line']);
  });

  it('saves an empty list for the full default order, else the explicit list', () => {
    expect(toSavedKeys(['line', 'description', 'quantity', 'price', 'discount', 'total'], columns)).toEqual([]);
    expect(toSavedKeys(['line', 'description', 'quantity', 'price', 'total'], columns)).toEqual(['line', 'description', 'quantity', 'price', 'total']);
    expect(toSavedKeys(['description', 'line', 'quantity', 'price', 'discount', 'total'], columns)).toHaveLength(6);
  });
});

describe('terminology editor scopes', () => {
  const keys = ['account.title', 'nav.customers', 'nav.users', 'users.title'];
  const text = (key: string) => ({ 'nav.customers': 'Customers العملاء', 'users.title': 'Users' })[key] ?? '';

  it('shows the menu, the changed messages or all, and searches keys and texts', () => {
    expect(termKeys(keys, {}, 'menu', '', text)).toEqual(['nav.customers', 'nav.users']);
    expect(termKeys(keys, { 'users.title': { en: 'Team' } }, 'changed', '', text)).toEqual(['users.title']);
    expect(termKeys(keys, {}, 'all', 'العملاء', text)).toEqual(['nav.customers']);
    expect(termKeys(keys, {}, 'all', 'TITLE', text)).toEqual(['account.title', 'users.title']);
  });
});
