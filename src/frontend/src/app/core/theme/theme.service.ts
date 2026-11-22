import { Directionality } from '@angular/cdk/bidi';
import { DOCUMENT, Injectable, computed, effect, inject } from '@angular/core';
import { PreferencesService } from './preferences.service';
import { mediaSignal } from './media';

export type ResolvedTheme = 'light' | 'dark';
export type Density = 'touch' | 'desktop';
export type Direction = 'rtl' | 'ltr';

/**
 * Keeps the attributes on `<html>` that design/tokens.css reads (DESIGN §13.1):
 * - `data-theme`: light or dark, from Light / Dark / System; System follows `prefers-color-scheme` live;
 * - `data-density`: desktop when the main pointer is fine (mouse), else touch; live;
 * - `dir` and `lang`, from the language. The CDK's Directionality follows too, so overlays,
 *   menus and key managers mirror live when the language changes.
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly prefs = inject(PreferencesService);
  private readonly document = inject(DOCUMENT);
  private readonly directionality = inject(Directionality);

  private readonly systemDark = mediaSignal('(prefers-color-scheme: dark)');
  private readonly finePointer = mediaSignal('(pointer: fine)');
  readonly reducedMotion = mediaSignal('(prefers-reduced-motion: reduce)');

  readonly theme = computed<ResolvedTheme>(() => {
    const mode = this.prefs.themeMode();
    return mode === 'Dark' || (mode === 'System' && this.systemDark()) ? 'dark' : 'light';
  });
  readonly density = computed<Density>(() => (this.finePointer() ? 'desktop' : 'touch'));
  readonly dir = computed<Direction>(() => (this.prefs.locale() === 'ar' ? 'rtl' : 'ltr'));
  readonly rtl = computed(() => this.dir() === 'rtl');

  constructor() {
    effect(() => this.apply(this.theme(), this.density(), this.dir(), this.prefs.locale()));
  }

  private apply(theme: ResolvedTheme, density: Density, dir: Direction, lang: string): void {
    const root = this.document.documentElement;
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-density', density);
    root.setAttribute('dir', dir);
    root.setAttribute('lang', lang);
    if (this.directionality.value !== dir) {
      this.directionality.valueSignal.set(dir);
      this.directionality.change.emit(dir);
    }
    const meta = this.document.querySelector('meta[name="theme-color"]');
    // The status bar matches the page background of the active scheme.
    const surface = getComputedStyle(root).getPropertyValue('--mk-surface').trim();
    if (meta && surface) {
      meta.setAttribute('content', surface);
    }
  }
}
