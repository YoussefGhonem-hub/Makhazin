import { EnvironmentProviders, Injectable, Provider, inject } from '@angular/core';
import { ApiError } from '../../core/api/api-error';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { formatNumber } from '../../core/i18n/format';
import { I18n } from '../../core/i18n/i18n.service';
import { PreferencesService } from '../../core/theme/preferences.service';

/**
 * The module's failures in words. A payment above a limit says which limit stopped it: the one this account gives
 * the user (in the account's currency), or the cash payout limit of the user's role (in the company's currency).
 * Everything else reads as in the core (`treasury.errors.<CODE>` with the API's details).
 */
@Injectable()
export class TreasuryErrorMessages extends ErrorMessages {
  private readonly texts = inject(I18n);
  private readonly preferences = inject(PreferencesService);

  override describe(error: unknown): string {
    const failure = ApiError.from(error);
    if (failure.code === 'TR_PAYMENT_LIMIT') {
      const source = failure.details['source'] === 'role' ? 'role' : 'account';
      return this.texts.t(`treasury.limits.${source}`, { limit: this.money(failure.details['limit']), amount: this.money(failure.details['amount']) });
    }
    return super.describe(error);
  }

  private money(value: unknown): string {
    return typeof value === 'number' ? formatNumber(value, this.preferences.locale(), this.preferences.digitStyle(), { minimumFractionDigits: 2, maximumFractionDigits: 3 }) : '';
  }
}

/** Given to the module's routes, so every message on its screens (the shared document actions' too) goes through it. */
export const TREASURY_PROVIDERS: (Provider | EnvironmentProviders)[] = [{ provide: ErrorMessages, useClass: TreasuryErrorMessages }, Notify];
