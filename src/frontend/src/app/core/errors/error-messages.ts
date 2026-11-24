import { Injectable, inject } from '@angular/core';
import { AbstractControl, FormArray, FormGroup, ValidationErrors } from '@angular/forms';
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
    // `errors.<CODE>` in the core, or in a module's own catalog (`sales.errors.<CODE>`).
    const key = this.i18n.find(`errors.${failure.code}`);
    if (key) {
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
      const key = this.i18n.find(`validation.${code}`) ?? this.i18n.find(`errors.${code}`);
      if (key) {
        return this.i18n.t(key);
      }
    }
    return this.i18n.t('validation.INVALID');
  }

  /**
   * The message for a control's errors (Angular validators and `{ server: CODE }`), the first one
   * that applies. `<mk-field>` and the line editor both show it.
   */
  control(errors: ValidationErrors, patternKey = 'validation.INVALID'): string {
    if (errors['server']) return this.field(String(errors['server']));
    if (errors['required']) return this.i18n.t('validation.REQUIRED');
    if (errors['email']) return this.i18n.t('validation.EMAIL');
    if (errors['minlength']) return this.i18n.t('validation.MIN_LENGTH', { min: errors['minlength'].requiredLength });
    if (errors['maxlength']) return this.i18n.t('validation.MAX_LENGTH', { max: errors['maxlength'].requiredLength });
    if (errors['min']) return this.i18n.t('validation.MIN', { min: errors['min'].min });
    if (errors['max']) return this.i18n.t('validation.MAX', { max: errors['max'].max });
    if (errors['pattern']) return this.i18n.t(patternKey);
    if (errors['mismatch']) return this.i18n.t('validation.MISMATCH');
    const first = Object.keys(errors)[0];
    const key = this.i18n.find(`validation.${first}`);
    return this.i18n.t(key ?? 'validation.INVALID');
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
 * An API error path in the form's terms: `Lines[3].Quantity` (FluentValidation) and
 * `lines[3].quantity` both become `lines.3.quantity`.
 */
export function formPath(apiPath: string): string {
  return apiPath
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter((part) => part !== '')
    .map((part) => part[0].toLowerCase() + part.slice(1))
    .join('.');
}

/**
 * Every field error of a failed request, by form path (`lines.3.quantity` → `STOCK_SHORT`), with
 * the single-field errors (`details.field`) included. The line editor shows the ones of its lines.
 */
export function serverErrorPaths(error: unknown): Record<string, string> {
  const failure = ApiError.from(error);
  const result: Record<string, string> = {};
  for (const [field, codes] of Object.entries(failure.fieldErrors)) {
    // Prefer a machine code (INVALID_CODE) over the English text built-in validators send.
    if (codes.length > 0) result[formPath(field)] = codes.find((c) => MACHINE_CODE.test(c)) ?? codes[0];
  }
  if (failure.field) result[formPath(failure.field)] = failure.code;
  return result;
}

/**
 * Puts the field errors of a 400 VALIDATION_FAILED (`errors: { field: [codes] }`), or the single
 * field of errors such as DUPLICATE_CODE (`details.field`), onto the form's controls as
 * `{ server: code }`. Paths such as `Lines[3].Quantity` reach the control `lines.3.quantity`.
 * Returns true when at least one control got an error.
 */
export function applyServerErrors(form: AbstractControl, error: unknown): boolean {
  let applied = false;
  for (const [field, code] of Object.entries(serverErrorPaths(error))) {
    const control = findControl(form, field);
    if (control) {
      control.setErrors({ ...(control.errors ?? {}), server: code });
      control.markAsTouched();
      applied = true;
    }
  }
  return applied;
}
