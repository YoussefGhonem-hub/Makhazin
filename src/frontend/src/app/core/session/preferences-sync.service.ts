import { Injectable, inject } from '@angular/core';
import { MeApi } from '../api/api';
import type { DigitStyle, ThemeMode } from '../api/api-types';
import { I18n } from '../i18n/i18n.service';
import { PreferencesService, type Locale } from '../theme/preferences.service';
import { SessionService } from './session.service';

/**
 * Changes a preference on the device at once and, when signed in, on the profile
 * (`PUT /api/me/preferences`). A failed save keeps the device choice.
 */
@Injectable({ providedIn: 'root' })
export class PreferencesSync {
  private readonly prefs = inject(PreferencesService);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly api = inject(MeApi);

  async setLocale(locale: Locale): Promise<void> {
    await this.i18n.use(locale);
    await this.push();
  }

  async setTheme(mode: ThemeMode): Promise<void> {
    this.prefs.setThemeMode(mode);
    await this.push();
  }

  async setDigits(style: DigitStyle): Promise<void> {
    this.prefs.setDigitStyle(style);
    await this.push();
  }

  private async push(): Promise<void> {
    if (!this.session.signedIn()) {
      return;
    }
    try {
      await this.api.updatePreferences(this.prefs.snapshot());
    } catch {
      // Kept on this device; the profile catches up on the next change.
    }
  }
}
