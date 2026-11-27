import { TestBed } from '@angular/core/testing';
import { ApiError } from '../../core/api/api-error';
import { ErrorMessages } from '../../core/errors/error-messages';
import { I18n } from '../../core/i18n/i18n.service';
import { PreferencesService } from '../../core/theme/preferences.service';
import en from './i18n/en.json';
import { TREASURY_PROVIDERS } from './treasury-errors';

describe('treasury error messages', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [...TREASURY_PROVIDERS] });
    TestBed.inject(PreferencesService).setLocale('en');
    TestBed.inject(I18n).register('en', { errors: { UNKNOWN: 'Unknown' }, ...en });
  });

  it('says which limit stopped a payment', () => {
    const errors = TestBed.inject(ErrorMessages);
    const account = errors.describe(new ApiError(403, 'TR_PAYMENT_LIMIT', {}, { source: 'account', limit: 5000, amount: 7200.5 }));
    const role = errors.describe(new ApiError(403, 'TR_PAYMENT_LIMIT', {}, { source: 'role', limit: 10000, amount: 12000 }));
    expect(account).toContain('this account');
    expect(account).toContain('5,000.00');
    expect(account).toContain('7,200.50');
    expect(role).toContain('role');
    expect(role).toContain('10,000.00');
    expect(role).not.toBe(account);
  });

  it('words every other code from the module catalog', () => {
    expect(TestBed.inject(ErrorMessages).describe(new ApiError(409, 'TR_INSUFFICIENT_BALANCE', {}, { account: 'CB-0001', balance: -50 }))).toContain('CB-0001');
  });
});
