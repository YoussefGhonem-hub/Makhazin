import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { CalendarSettings } from '../../core/i18n/hijri';
import { PreferencesService } from '../../core/theme/preferences.service';
import { DateRange } from './calendar';
import { MkDatePicker, MkDateRangePicker, parseDateText, parseRangeText } from './date-picker';

@Component({
  imports: [MkDatePicker, MkDateRangePicker, ReactiveFormsModule],
  template: `
    <mk-date-picker inputId="day" [formControl]="day" [min]="min()" [max]="max()" [hijri]="hijri()" />
    <mk-date-range-picker inputId="period" [formControl]="period" />
  `,
})
class Host {
  readonly day = new FormControl<string | null>('2026-11-22');
  readonly period = new FormControl<DateRange | null>(null);
  readonly min = signal<string | null>(null);
  readonly max = signal<string | null>(null);
  readonly hijri = signal<boolean | null>(false);
}

/** Desktop (a fine pointer) or touch, as ThemeService reads it. */
function stubPointer(fine: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: fine)' ? fine : false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

describe('typed dates', () => {
  it('reads day-first and ISO dates in Western or Arabic-Indic digits', () => {
    expect(parseDateText('22/11/2026')).toBe('2026-11-22');
    expect(parseDateText('٢٢/١١/٢٠٢٦')).toBe('2026-11-22');
    expect(parseDateText('2026-11-22')).toBe('2026-11-22');
    expect(parseDateText(' 1-3-26 ')).toBe('2026-03-01');
    expect(parseDateText('1.3.2026')).toBe('2026-03-01');
  });

  it('tells empty from wrong', () => {
    expect(parseDateText('')).toBeNull();
    expect(parseDateText('   ')).toBeNull();
    expect(parseDateText('31/2/2026')).toBeUndefined();
    expect(parseDateText('tomorrow')).toBeUndefined();
  });

  it('reads ranges with a dash, "to" or «إلى», in either order', () => {
    expect(parseRangeText('1/11/2026 – 30/11/2026')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(parseRangeText('30/11/2026 - 1/11/2026')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(parseRangeText('١/١١/٢٠٢٦ إلى ٥/١١/٢٠٢٦')).toEqual({ from: '2026-11-01', to: '2026-11-05' });
    expect(parseRangeText('1/11/2026')).toEqual({ from: '2026-11-01', to: null });
    expect(parseRangeText('soon – later')).toBeUndefined();
    expect(parseRangeText('')).toBeNull();
  });
});

describe('MkDatePicker and MkDateRangePicker', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;

  const el = () => fixture.nativeElement as HTMLElement;
  const input = (id: string) => el().querySelector<HTMLInputElement>(`#${id}`)!;
  const toggle = (id: string) => input(id).parentElement!.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!;
  const overlay = () => document.querySelector<HTMLElement>('.cdk-overlay-container')!;
  const type = (id: string, text: string) => {
    input(id).value = text;
    input(id).dispatchEvent(new Event('input'));
    input(id).dispatchEvent(new FocusEvent('blur'));
    fixture.detectChanges();
  };

  function start(fine = true, locale: 'ar' | 'en' = 'en'): void {
    localStorage.clear();
    stubPointer(fine);
    TestBed.configureTestingModule({ providers: [{ provide: CalendarSettings, useValue: { hijri: signal(false) } }] });
    TestBed.inject(PreferencesService).setLocale(locale);
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 22, 9, 30));
  });

  afterEach(() => {
    fixture?.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.querySelectorAll('.cdk-overlay-container').forEach((e) => e.remove());
  });

  it('shows the value formatted in the user\'s language', () => {
    start(true, 'en');
    expect(input('day').value).toBe('Nov 22, 2026');
  });

  it('takes a typed date on blur (forms get the ISO day)', () => {
    start();
    type('day', '1/12/2026');
    expect(host.day.value).toBe('2026-12-01');
    expect(input('day').value).toBe('Dec 1, 2026');
    type('day', '');
    expect(host.day.value).toBeNull();
  });

  it('flags text that is not a date, and dates outside min / max', () => {
    start();
    type('day', 'yesterday');
    expect(host.day.errors).toEqual({ INVALID_FORMAT: true });
    expect(input('day').getAttribute('aria-invalid')).toBe('true');
    expect(host.day.value).toBe('2026-11-22');
    host.max.set('2026-11-30');
    fixture.detectChanges();
    type('day', '5/12/2026');
    expect(host.day.errors).toEqual({ OUT_OF_RANGE: true });
    type('day', '25/11/2026');
    expect(host.day.errors).toBeNull();
    expect(host.day.value).toBe('2026-11-25');
  });

  it('follows the form\'s disabled state', () => {
    start();
    host.day.disable();
    fixture.detectChanges();
    expect(input('day').disabled).toBe(true);
    expect(toggle('day').disabled).toBe(true);
  });

  it('opens the calendar as a dialog under the field on desktop, chooses a day and closes', async () => {
    start(true);
    expect(toggle('day').getAttribute('aria-expanded')).toBe('false');
    toggle('day').click();
    fixture.detectChanges();
    expect(toggle('day').getAttribute('aria-expanded')).toBe('true');
    const dialog = overlay().querySelector<HTMLElement>('.mk-floating[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(toggle('day').getAttribute('aria-controls')).toBe(dialog.id);
    await fixture.whenStable();
    expect(document.activeElement?.getAttribute('data-date')).toBe('2026-11-22');
    overlay().querySelector<HTMLElement>('td[data-date="2026-11-24"]')!.click();
    fixture.detectChanges();
    expect(host.day.value).toBe('2026-11-24');
    expect(toggle('day').getAttribute('aria-expanded')).toBe('false');
    expect(overlay().querySelector('.mk-floating')).toBeNull();
  });

  it('closes with Escape and gives focus back to the calendar button', async () => {
    start(true);
    toggle('day').click();
    fixture.detectChanges();
    await fixture.whenStable();
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(toggle('day').getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle('day'));
  });

  it('opens a bottom sheet on touch', () => {
    start(false);
    toggle('day').click();
    fixture.detectChanges();
    expect(overlay().querySelector('.mk-sheet-pane .mk-dialog--sheet')).not.toBeNull();
    expect(overlay().querySelector('[role="dialog"][aria-modal="true"]')).not.toBeNull();
  });

  it('shows the Hijri date under the field when asked', () => {
    start(true, 'ar');
    expect(el().querySelector('.hijri')).toBeNull();
    host.hijri.set(true);
    fixture.detectChanges();
    const line = el().querySelector('.hijri')!;
    expect(line.textContent).toContain('جمادى الآخرة 1448');
    expect(input('day').getAttribute('aria-describedby')).toContain(line.id);
  });

  it('chooses a range with two clicks on desktop', () => {
    start(true);
    toggle('period').click();
    fixture.detectChanges();
    overlay().querySelector<HTMLElement>('td[data-date="2026-11-03"]')!.click();
    fixture.detectChanges();
    expect(host.period.value).toBeNull();
    overlay().querySelector<HTMLElement>('td[data-date="2026-11-09"]')!.click();
    fixture.detectChanges();
    expect(host.period.value).toEqual({ from: '2026-11-03', to: '2026-11-09' });
    expect(input('period').value).toBe('Nov 3, 2026 – Nov 9, 2026');
  });

  it('fills both ends from a quick range', () => {
    start(true);
    toggle('period').click();
    fixture.detectChanges();
    const quick = [...overlay().querySelectorAll<HTMLButtonElement>('.quick button')];
    expect(quick).toHaveLength(5);
    quick[3].click(); // last month
    fixture.detectChanges();
    expect(host.period.value).toEqual({ from: '2026-10-01', to: '2026-10-31' });
  });

  it('keeps the touch sheet open until Done', () => {
    start(false);
    toggle('period').click();
    fixture.detectChanges();
    overlay().querySelector<HTMLElement>('td[data-date="2026-11-03"]')!.click();
    fixture.detectChanges();
    overlay().querySelector<HTMLElement>('td[data-date="2026-11-05"]')!.click();
    fixture.detectChanges();
    expect(host.period.value).toBeNull();
    const done = [...overlay().querySelectorAll<HTMLButtonElement>('.sheet-footer button')].at(-1)!;
    done.click();
    fixture.detectChanges();
    expect(host.period.value).toEqual({ from: '2026-11-03', to: '2026-11-05' });
  });

  it('accepts a typed range and the grid\'s "from|to" text', () => {
    start(true);
    type('period', '1/11/2026 – 15/11/2026');
    expect(host.period.value).toEqual({ from: '2026-11-01', to: '2026-11-15' });
    host.period.setValue('2026-10-01|2026-10-05' as unknown as DateRange);
    fixture.detectChanges();
    expect(input('period').value).toBe('Oct 1, 2026 – Oct 5, 2026');
  });
});
