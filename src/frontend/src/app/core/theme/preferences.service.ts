import { Injectable, signal } from '@angular/core';
import type { DigitStyle, MeUserDto, ThemeMode, UpdatePreferencesRequest } from '../api/api-types';
import { StorageKeys, readLocal, writeLocal } from '../storage';

export type Locale = 'ar' | 'en';

const THEMES: readonly ThemeMode[] = ['System', 'Light', 'Dark'];
const DIGITS: readonly DigitStyle[] = ['Western', 'ArabicIndic'];

/** DESIGN §11: the device language when it is Arabic or English, otherwise Arabic. */
export function initialLocale(): Locale {
  const saved = readLocal(StorageKeys.locale);
  if (saved === 'ar' || saved === 'en') {
    return saved;
  }
  const device = (globalThis.navigator?.language ?? 'ar').slice(0, 2).toLowerCase();
  return device === 'en' ? 'en' : 'ar';
}

function initial<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  const saved = readLocal(key) as T | null;
  return saved && allowed.includes(saved) ? saved : fallback;
}

/**
 * The user's language, theme and digit choices. They are kept on the device (so they apply before
 * sign-in) and, once signed in, on the profile (`/api/me`, `PUT /api/me/preferences`).
 */
@Injectable({ providedIn: 'root' })
export class PreferencesService {
  readonly locale = signal<Locale>(initialLocale());
  readonly themeMode = signal<ThemeMode>(initial(StorageKeys.theme, THEMES, 'System'));
  readonly digitStyle = signal<DigitStyle>(initial(StorageKeys.digits, DIGITS, 'Western'));

  setLocale(locale: Locale): void {
    this.locale.set(locale);
    writeLocal(StorageKeys.locale, locale);
  }

  setThemeMode(mode: ThemeMode): void {
    this.themeMode.set(mode);
    writeLocal(StorageKeys.theme, mode);
  }

  setDigitStyle(style: DigitStyle): void {
    this.digitStyle.set(style);
    writeLocal(StorageKeys.digits, style);
  }

  /** Takes the preferences saved on the profile. */
  applyFromProfile(user: Pick<MeUserDto, 'locale' | 'themeMode' | 'digitStyle'>): void {
    if (user.locale === 'ar' || user.locale === 'en') {
      this.setLocale(user.locale);
    }
    if (THEMES.includes(user.themeMode)) {
      this.setThemeMode(user.themeMode);
    }
    if (DIGITS.includes(user.digitStyle)) {
      this.setDigitStyle(user.digitStyle);
    }
  }

  /** The body of `PUT /api/me/preferences`. */
  snapshot(): UpdatePreferencesRequest {
    return { locale: this.locale(), themeMode: this.themeMode(), digitStyle: this.digitStyle() };
  }
}
