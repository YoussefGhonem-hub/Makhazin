import { Injectable, inject } from '@angular/core';
import { AbstractControl, FormArray, FormGroup } from '@angular/forms';
import { ApiError } from '../api/api-error';
import { formatDate } from '../i18n/format';
import { I18n, TranslateParams } from '../i18n/i18n.service';
import { PreferencesService } from '../theme/preferences.service';

/** Codes FluentValidation sends as English text instead of a code (built-in validators). */
const MACHINE_CODE = /^[A-Z][A-Z0-9_]*$/;

/**
 * Turns API error codes into translated messages: `errors.<CODE>` for the whole request,
 * `validation.<CODE>` for one field (DESIGN §11: no hard-coded strings).
 */
@Injectable({ providedIn: 'root' })
export class ErrorMessages {
  private readonly i18n = inject(I18n);
  private readonly prefs = inject(PreferencesService);

  describe(error: unknown): string {
    const failure = ApiError.from(error);
    const key = `errors.${failure.code}`;
    if (this.i18n.has(key)) {
      return this.i18n.t(key, this.params(failure));
    }
    if (failure.code === 'VALIDATION_FAILED') {
      return this.i18n.t('errors.VALIDATION_FAILED');
    }
    return this.i18n.t(failure.status >= 500 ? 'errors.INTERNAL_ERROR' : 'errors.UNKNOWN');
  }

  /** The message for one field error code (`REQUIRED`, `PASSWORD_TOO_SHORT`, or a backend message). */
  field(code: string): string {
    if (MACHINE_CODE.test(code)) {
      if (this.i18n.has(`validation.${code}`)) {
        return this.i18n.t(`validation.${code}`);
      }
      if (this.i18n.has(`errors.${code}`)) {
        return this.i18n.t(`errors.${code}`);
      }
    }
    return this.i18n.t('validation.INVALID');
  }

  private params(failure: ApiError): TranslateParams {
    const params: TranslateParams = {};
    for (const [key, value] of Object.entries(failure.details)) {
      if (typeof value === 'number') {
        params[key] = value;
      } else if (typeof value === 'string') {
        params[key] = /^\d{4}-\d{2}-\d{2}T/.test(value) ? formatDate(value, this.prefs.locale(), this.prefs.digitStyle(), 'datetime') : value;
      }
    }
    return params;
  }
}

function findControl(form: AbstractControl, path: string): AbstractControl | null {
  let control: AbstractControl | null = form;
  for (const part of path.split('.')) {
    if (control instanceof FormGroup) {
      control = control.controls[part] ?? null;
    } else if (control instanceof FormArray) {
      control = control.at(Number(part)) ?? null;
    } else {
      return null;
    }
    if (!control) {
      return null;
    }
  }
  return control;
}

/**
 * Puts the field errors of a 400 VALIDATION_FAILED (`errors: { field: [codes] }`), or the single
 * field of errors such as DUPLICATE_CODE (`details.field`), onto the form's controls as
 * `{ server: code }`. Returns true when at least one control got an error.
 */
export function applyServerErrors(form: AbstractControl, error: unknown): boolean {
  const failure = ApiError.from(error);
  let applied = false;
  const set = (field: string, code: string) => {
    const control = findControl(form, field);
    if (control) {
      control.setErrors({ ...(control.errors ?? {}), server: code });
      control.markAsTouched();
      applied = true;
    }
  };
  for (const [field, codes] of Object.entries(failure.fieldErrors)) {
    if (codes.length > 0) {
      // Prefer a machine code (INVALID_CODE) over the English text built-in validators send.
      set(field, codes.find((c) => MACHINE_CODE.test(c)) ?? codes[0]);
    }
  }
  if (failure.field) {
    set(failure.field, failure.code);
  }
  return applied;
}
