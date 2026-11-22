import { TestBed } from '@angular/core/testing';
import { StorageKeys } from '../storage';
import { PreferencesService } from './preferences.service';
import { ThemeService } from './theme.service';

/** A controllable matchMedia: each query has a state and listeners that can be fired. */
class FakeMedia {
  private readonly states = new Map<string, boolean>();
  private readonly listeners = new Map<string, Set<(e: MediaQueryListEvent) => void>>();

  set(query: string, matches: boolean): void {
    this.states.set(query, matches);
    for (const listener of this.listeners.get(query) ?? []) listener({ matches } as MediaQueryListEvent);
  }

  matchMedia = (query: string): MediaQueryList => {
    const listeners = this.listeners.get(query) ?? new Set();
    this.listeners.set(query, listeners);
    return {
      matches: this.states.get(query) ?? false,
      media: query,
      addEventListener: (_: string, l: (e: MediaQueryListEvent) => void) => listeners.add(l),
      removeEventListener: (_: string, l: (e: MediaQueryListEvent) => void) => listeners.delete(l),
    } as unknown as MediaQueryList;
  };
}

describe('ThemeService (DESIGN §13.1: attributes on <html>)', () => {
  let media: FakeMedia;
  const root = document.documentElement;

  function start(): { theme: ThemeService; prefs: PreferencesService } {
    TestBed.configureTestingModule({});
    const theme = TestBed.inject(ThemeService);
    const prefs = TestBed.inject(PreferencesService);
    TestBed.tick();
    return { theme, prefs };
  }

  beforeEach(() => {
    localStorage.clear();
    media = new FakeMedia();
    vi.stubGlobal('matchMedia', media.matchMedia);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('follows the device theme live with System', () => {
    media.set('(prefers-color-scheme: dark)', false);
    const { theme } = start();
    expect(root.getAttribute('data-theme')).toBe('light');
    media.set('(prefers-color-scheme: dark)', true);
    TestBed.tick();
    expect(theme.theme()).toBe('dark');
    expect(root.getAttribute('data-theme')).toBe('dark');
  });

  it('uses the chosen theme over the device and saves it', () => {
    media.set('(prefers-color-scheme: dark)', true);
    const { prefs } = start();
    prefs.setThemeMode('Light');
    TestBed.tick();
    expect(root.getAttribute('data-theme')).toBe('light');
    expect(localStorage.getItem(StorageKeys.theme)).toBe('Light');
    prefs.setThemeMode('Dark');
    TestBed.tick();
    expect(root.getAttribute('data-theme')).toBe('dark');
  });

  it('sets the desktop density for a fine pointer and touch otherwise, live', () => {
    media.set('(pointer: fine)', true);
    start();
    expect(root.getAttribute('data-density')).toBe('desktop');
    media.set('(pointer: fine)', false);
    TestBed.tick();
    expect(root.getAttribute('data-density')).toBe('touch');
  });

  it('sets dir and lang from the language', () => {
    localStorage.setItem(StorageKeys.locale, 'ar');
    const { prefs, theme } = start();
    expect(root.getAttribute('dir')).toBe('rtl');
    expect(root.getAttribute('lang')).toBe('ar');
    prefs.setLocale('en');
    TestBed.tick();
    expect(theme.rtl()).toBe(false);
    expect(root.getAttribute('dir')).toBe('ltr');
    expect(root.getAttribute('lang')).toBe('en');
  });

  it('takes the preferences saved on the profile', () => {
    const { prefs } = start();
    prefs.applyFromProfile({ locale: 'en', themeMode: 'Dark', digitStyle: 'ArabicIndic' });
    TestBed.tick();
    expect(root.getAttribute('lang')).toBe('en');
    expect(root.getAttribute('data-theme')).toBe('dark');
    expect(prefs.digitStyle()).toBe('ArabicIndic');
    expect(localStorage.getItem(StorageKeys.digits)).toBe('ArabicIndic');
  });

  it('defaults to Arabic for a device language other than English', () => {
    vi.stubGlobal('navigator', { ...navigator, language: 'fr-FR' });
    const { prefs } = start();
    expect(prefs.locale()).toBe('ar');
  });
});
