import { Pipe, PipeTransform, inject } from '@angular/core';
import { PreferencesService } from '../theme/preferences.service';
import { DateStyle, formatDate, formatMoney, formatNumber, formatRelative, toDigits } from './format';
import { I18n, TranslateParams } from './i18n.service';

// The pipes are impure: they read signals (language, digit style), so a language switch re-renders
// every view at once without a reload.

/** `{{ 'users.title' | t }}`, `{{ 'users.count' | t: { count: n } }}` */
@Pipe({ name: 't', pure: false })
export class TranslatePipe implements PipeTransform {
  private readonly i18n = inject(I18n);

  transform(key: string | null | undefined, params?: TranslateParams): string {
    return key ? this.i18n.t(key, params) : '';
  }
}

/** Numbers in the user's digit style: `{{ total | mkNumber: { minimumFractionDigits: 2 } }}` */
@Pipe({ name: 'mkNumber', pure: false })
export class NumberPipe implements PipeTransform {
  private readonly prefs = inject(PreferencesService);

  transform(value: number | null | undefined, options?: Intl.NumberFormatOptions): string {
    return formatNumber(value, this.prefs.locale(), this.prefs.digitStyle(), options);
  }
}

/** Digits inside text (codes, phones) in the user's digit style. */
@Pipe({ name: 'mkDigits', pure: false })
export class DigitsPipe implements PipeTransform {
  private readonly prefs = inject(PreferencesService);

  transform(value: string | number | null | undefined): string {
    return value === null || value === undefined ? '' : toDigits(String(value), this.prefs.digitStyle());
  }
}

@Pipe({ name: 'mkMoney', pure: false })
export class MoneyPipe implements PipeTransform {
  private readonly prefs = inject(PreferencesService);

  transform(value: number | null | undefined, currency: string): string {
    return formatMoney(value, currency, this.prefs.locale(), this.prefs.digitStyle());
  }
}

@Pipe({ name: 'mkDate', pure: false })
export class DatePipe implements PipeTransform {
  private readonly prefs = inject(PreferencesService);

  transform(value: string | Date | null | undefined, style: DateStyle | 'relative' = 'date'): string {
    return style === 'relative'
      ? formatRelative(value, this.prefs.locale(), this.prefs.digitStyle())
      : formatDate(value, this.prefs.locale(), this.prefs.digitStyle(), style);
  }
}

/** The bilingual name of a record: `{{ company | mkName }}`. */
@Pipe({ name: 'mkName', pure: false })
export class NamePipe implements PipeTransform {
  private readonly i18n = inject(I18n);

  transform(record: { nameAr?: string | null; nameEn?: string | null } | null | undefined): string {
    return this.i18n.name(record);
  }
}

export const I18N_PIPES = [TranslatePipe, NumberPipe, DigitsPipe, MoneyPipe, DatePipe, NamePipe] as const;
