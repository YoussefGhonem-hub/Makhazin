import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { FormControl, FormGroup } from '@angular/forms';
import { ApiError } from '../api/api-error';
import { I18n } from '../i18n/i18n.service';
import { PreferencesService } from '../theme/preferences.service';
import { ErrorMessages, applyServerErrors } from './error-messages';

describe('API errors', () => {
  let messages: ErrorMessages;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({});
    const i18n = TestBed.inject(I18n);
    TestBed.inject(PreferencesService).setLocale('en');
    i18n.register('en', {
      errors: { UNKNOWN: 'Something went wrong.', INTERNAL_ERROR: 'Server trouble.', NETWORK: 'Offline.', USER_LIMIT_REACHED: 'Limit of {limit} users.', VALIDATION_FAILED: 'Check the form.' },
      validation: { INVALID: 'Check this value.', INVALID_CODE: 'Letters and numbers only.' },
    });
    messages = TestBed.inject(ErrorMessages);
  });

  it('reads the ProblemDetails code, field errors and details', () => {
    const error = ApiError.from(
      new HttpErrorResponse({ status: 409, error: { code: 'DUPLICATE_CODE', details: { field: 'code' }, errors: { name: ['REQUIRED'] } } }),
    );
    expect(error.code).toBe('DUPLICATE_CODE');
    expect(error.field).toBe('code');
    expect(error.fieldErrors).toEqual({ name: ['REQUIRED'] });
  });

  it('treats a failed connection as NETWORK and a codeless 500 as INTERNAL_ERROR', () => {
    expect(ApiError.from(new HttpErrorResponse({ status: 0 })).code).toBe('NETWORK');
    expect(ApiError.from(new HttpErrorResponse({ status: 502, error: 'Bad gateway' })).code).toBe('INTERNAL_ERROR');
  });

  it('translates codes with their details as parameters', () => {
    expect(messages.describe(new ApiError(409, 'USER_LIMIT_REACHED', {}, { limit: 5 }))).toBe('Limit of 5 users.');
    expect(messages.describe(new ApiError(400, 'SOMETHING_NEW'))).toBe('Something went wrong.');
    expect(messages.describe(new ApiError(500, 'SOMETHING_NEW'))).toBe('Server trouble.');
  });

  it('turns field codes into messages and English validator text into a generic one', () => {
    expect(messages.field('INVALID_CODE')).toBe('Letters and numbers only.');
    expect(messages.field("'Code' must not be empty.")).toBe('Check this value.');
  });

  it('puts field errors on the form, preferring machine codes', () => {
    const form = new FormGroup({ code: new FormControl(''), email: new FormControl(''), other: new FormControl('') });
    const applied = applyServerErrors(
      form,
      new ApiError(400, 'VALIDATION_FAILED', { code: ["'Code' must not be empty.", 'INVALID_CODE'], email: ["'Email' is not a valid email address."] }),
    );
    expect(applied).toBe(true);
    expect(form.controls.code.errors).toEqual({ server: 'INVALID_CODE' });
    expect(form.controls.email.errors?.['server']).toContain('Email');
    expect(form.controls.other.errors).toBeNull();
    expect(form.controls.code.touched).toBe(true);
  });

  it('puts single-field conflicts (DUPLICATE_CODE) on their field', () => {
    const form = new FormGroup({ code: new FormControl('MAIN') });
    expect(applyServerErrors(form, new ApiError(409, 'DUPLICATE_CODE', {}, { field: 'code' }))).toBe(true);
    expect(form.controls.code.errors).toEqual({ server: 'DUPLICATE_CODE' });
  });

  it('reports false when nothing maps to the form', () => {
    const form = new FormGroup({ code: new FormControl('') });
    expect(applyServerErrors(form, new ApiError(409, 'LAST_BRANCH'))).toBe(false);
  });
});
