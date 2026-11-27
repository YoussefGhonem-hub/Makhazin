import { Injectable, inject } from '@angular/core';
import { formatAmount, formatQuantity } from '../../../core/i18n/format';
import { PreferencesService } from '../../../core/theme/preferences.service';

/** Quantities and amounts formatted in code (option hints, messages), with the user's language and digits. */
@Injectable({ providedIn: 'root' })
export class MkQuantity {
  private readonly prefs = inject(PreferencesService);

  format(value: number | null | undefined, maxDecimals = 6): string {
    return formatQuantity(value, this.prefs.locale(), this.prefs.digitStyle(), maxDecimals);
  }

  amount(value: number | null | undefined, currency: string | null | undefined): string {
    return formatAmount(value, currency, this.prefs.locale(), this.prefs.digitStyle());
  }
}
