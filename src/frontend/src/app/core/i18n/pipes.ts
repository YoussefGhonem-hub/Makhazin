import { Pipe, PipeTransform, inject } from '@angular/core';
import { PreferencesService } from '../theme/preferences.service';
import { DateStyle, formatAmount, formatDate, formatMoney, formatNumber, formatQuantity, formatRate, formatRelative, toDigits } from './format';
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

/** An amount with its currency, in the currency's decimals: `{{ total | mkMoney: 'EGP' }}` → «1,250.00 ج.م». */
@Pipe({ name: 'mkMoney', pure: false })
export class MoneyPipe implements PipeTransform {
  private readonly prefs = inject(PreferencesService);

  transform(value: number | null | undefined, currency: string): string {
    return formatMoney(value, currency, this.prefs.locale(), this.prefs.digitStyle());
  }
}

/** An amount without the currency, in the currency's decimals (grid cells, line totals): `{{ net | mkAmount: 'SAR' }}`. */
@Pipe({ name: 'mkAmount', pure: false })
export class AmountPipe implements PipeTransform {
  private readonly prefs = inject(PreferencesService);

  transform(value: number | null | undefined, currency: string | null | undefined): string {
    return formatAmount(value, currency, this.prefs.locale(), this.prefs.digitStyle());
  }
}

/** A quantity without trailing zeros, at most 6 decimals (or the unit's): `{{ qty | mkQty }}`, `{{ qty | mkQty: 3 }}`. */
@Pipe({ name: 'mkQty', pure: false })
export class QuantityPipe implements PipeTransform {
  private readonly prefs = inject(PreferencesService);

  transform(value: number | null | undefined, maxDecimals = 6): string {
    return formatQuantity(value, this.prefs.locale(), this.prefs.digitStyle(), maxDecimals);
  }
}

/** An exchange rate, up to 8 decimals: `{{ rate | mkRate }}`. */
@Pipe({ name: 'mkRate', pure: false })
export class RatePipe implements PipeTransform {
  private readonly prefs = inject(PreferencesService);

  transform(value: number | null | undefined): string {
    return formatRate(value, this.prefs.locale(), this.prefs.digitStyle());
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

export const I18N_PIPES = [TranslatePipe, NumberPipe, DigitsPipe, MoneyPipe, AmountPipe, QuantityPipe, RatePipe, DatePipe, NamePipe] as const;
