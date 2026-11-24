import { TestBed } from '@angular/core/testing';
import { FormArray, FormControl, FormGroup } from '@angular/forms';
import { ApiError } from '../api/api-error';
import { ErrorMessages, applyServerErrors, formPath, serverErrorPaths } from '../errors/error-messages';
import { notificationText } from '../notifications/notification-text';
import { PreferencesService } from '../theme/preferences.service';
import { MODULE_CATALOGS } from './catalogs';
import { I18n, MODULE_NAMESPACES } from './i18n.service';

describe('module catalogs (core/i18n/catalogs.ts)', () => {
  it('registers one catalog per module namespace', () => {
    expect(MODULE_NAMESPACES).toEqual(MODULE_CATALOGS.map((c) => c.namespace));
    expect(MODULE_NAMESPACES).toEqual(expect.arrayContaining(['accounting', 'partners', 'treasury', 'tax', 'inventory', 'purchasing', 'sales', 'pos']));
  });

  it('loads the core and every module catalog of the language together, and switches without a reload', async () => {
    const i18n = TestBed.inject(I18n);
    await i18n.use('en');
    expect(i18n.t('common.save')).toBe('Save');
    expect(i18n.t('sales.title')).toBe('Sales');
    expect(i18n.t('pos.till.title')).toBe('Till');
    await i18n.use('ar');
    expect(i18n.t('sales.title')).toBe('المبيعات');
    expect(i18n.t('accounting.title')).toBe('الحسابات');
  });

  it("finds a module's own error, validation and alert messages after the core's", () => {
    const i18n = TestBed.inject(I18n);
    TestBed.inject(PreferencesService).setLocale('en');
    i18n.register('en', {
      errors: { NOT_FOUND: 'Not found' },
      sales: { errors: { CREDIT_LIMIT: 'Over the credit limit' } },
      inventory: { validation: { NEGATIVE_STOCK: 'Not enough stock' }, errors: { CREDIT_LIMIT: 'Inventory wording' } },
    });
    expect(i18n.find('errors.NOT_FOUND')).toBe('errors.NOT_FOUND');
    // The first catalog in registry order wins when two modules word the same code.
    expect(i18n.find('errors.CREDIT_LIMIT')).toBe('inventory.errors.CREDIT_LIMIT');
    expect(i18n.find('validation.NEGATIVE_STOCK')).toBe('inventory.validation.NEGATIVE_STOCK');
    expect(i18n.find('errors.NOPE')).toBeNull();

    const messages = TestBed.inject(ErrorMessages);
    expect(messages.describe(new ApiError(409, 'CREDIT_LIMIT'))).toBe('Inventory wording');
    expect(messages.field('NEGATIVE_STOCK')).toBe('Not enough stock');
  });
});

describe("a module's own alerts", () => {
  it('words an alert the core does not know from the module catalog, else the generic line', () => {
    const t = (key: string) => key;
    const find = (_core: string, suffix: string) => (suffix === 'alerts.sa.invoiceOverdue' ? 'sales.alerts.sa.invoiceOverdue' : null);
    expect(notificationText({ alertKey: 'sa.invoiceOverdue', params: { number: 'SI-1' } }, 'en', t, find)).toBe('sales.alerts.sa.invoiceOverdue');
    expect(notificationText({ alertKey: 'pu.billDue', params: {} }, 'en', t, find)).toBe('notifications.generic');
  });
});

describe('server error paths', () => {
  it('turns API paths into form paths', () => {
    expect(formPath('Lines[3].Quantity')).toBe('lines.3.quantity');
    expect(formPath('lines[0].unitPrice')).toBe('lines.0.unitPrice');
    expect(formPath('documentDate')).toBe('documentDate');
  });

  it('collects every field error by form path, single-field errors included', () => {
    const error = new ApiError(400, 'VALIDATION_FAILED', { 'Lines[1].Quantity': ["'Quantity' must be greater than 0.", 'MUST_BE_POSITIVE'], 'Lines[2]': ['STOCK_SHORT'] }, { field: 'Reference' });
    expect(serverErrorPaths(error)).toEqual({ 'lines.1.quantity': 'MUST_BE_POSITIVE', 'lines.2': 'STOCK_SHORT', reference: 'VALIDATION_FAILED' });
  });

  it('puts errors with API paths onto the line controls', () => {
    const form = new FormGroup({ lines: new FormArray([new FormGroup({ quantity: new FormControl(1) }), new FormGroup({ quantity: new FormControl(0) })]) });
    expect(applyServerErrors(form, new ApiError(400, 'VALIDATION_FAILED', { 'Lines[1].Quantity': ['MUST_BE_POSITIVE'] }))).toBe(true);
    expect(form.get('lines.1.quantity')!.errors).toEqual({ server: 'MUST_BE_POSITIVE' });
    expect(form.get('lines.0.quantity')!.errors).toBeNull();
  });
});
