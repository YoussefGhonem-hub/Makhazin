import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PreferencesService } from '../../core/theme/preferences.service';
import { DateRange, MkCalendar, addMonths, parseIsoDate, startOfWeek, toIsoDate } from './calendar';

@Component({
  imports: [MkCalendar],
  template: `<mk-calendar [mode]="mode()" [(value)]="value" [(range)]="range" [min]="min()" [max]="max()" [hijri]="hijri()" (selected)="chosen.push($event)" (rangeComplete)="completed.push($event)" />`,
})
class Host {
  readonly mode = signal<'single' | 'range'>('single');
  readonly value = signal<string | null>('2026-11-22');
  readonly range = signal<DateRange | null>(null);
  readonly min = signal<string | null>(null);
  readonly max = signal<string | null>(null);
  readonly hijri = signal(false);
  readonly chosen: string[] = [];
  readonly completed: DateRange[] = [];
}

describe('MkCalendar (APG date picker grid)', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  let prefs: PreferencesService;

  const el = () => fixture.nativeElement as HTMLElement;
  const cell = (iso: string) => el().querySelector<HTMLElement>(`td[data-date="${iso}"]`)!;
  const focused = () => el().querySelector<HTMLElement>('td[tabindex="0"]')!.dataset['date'];
  const key = (key: string, init: KeyboardEventInit = {}) => {
    (el().querySelector('td[tabindex="0"]') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    fixture.detectChanges();
  };

  function start(locale: 'ar' | 'en' = 'en'): void {
    localStorage.clear();
    TestBed.configureTestingModule({});
    prefs = TestBed.inject(PreferencesService);
    prefs.setLocale(locale);
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 22, 9, 30));
  });

  afterEach(() => vi.useRealTimers());

  it('is a grid of the value month: today is aria-current, the value aria-selected, one tab stop', () => {
    start();
    expect(el().querySelector('table')!.getAttribute('role')).toBe('grid');
    expect(el().querySelectorAll('tbody td')).toHaveLength(42);
    expect(cell('2026-11-22').getAttribute('aria-current')).toBe('date');
    expect(cell('2026-11-22').getAttribute('aria-selected')).toBe('true');
    expect(cell('2026-11-21').getAttribute('aria-selected')).toBe('false');
    expect(el().querySelectorAll('td[tabindex="0"]')).toHaveLength(1);
    expect(focused()).toBe('2026-11-22');
    expect(el().textContent).toContain('November 2026');
  });

  it('starts the week on Sunday in English and Saturday in Arabic', () => {
    start('en');
    expect(el().querySelector('tbody td')!.getAttribute('data-date')).toBe('2026-11-01');
    TestBed.resetTestingModule();
    start('ar');
    // 1 November 2026 is a Sunday; the Arabic week starts the Saturday before.
    expect(el().querySelector('tbody td')!.getAttribute('data-date')).toBe('2026-10-31');
  });

  it('moves a day with the arrows in English (Right = next day)', () => {
    start('en');
    key('ArrowRight');
    expect(focused()).toBe('2026-11-23');
    key('ArrowLeft');
    key('ArrowLeft');
    expect(focused()).toBe('2026-11-21');
  });

  it('mirrors the arrows in Arabic (Left = next day)', () => {
    start('ar');
    key('ArrowLeft');
    expect(focused()).toBe('2026-11-23');
    key('ArrowRight');
    key('ArrowRight');
    expect(focused()).toBe('2026-11-21');
  });

  it('moves keyboard focus to the new day', async () => {
    start('en');
    cell('2026-11-22').focus();
    key('ArrowRight');
    await fixture.whenStable();
    expect(document.activeElement).toBe(cell('2026-11-23'));
  });

  it('moves a week with Up / Down, to the week ends with Home / End', () => {
    start('en');
    key('ArrowDown');
    expect(focused()).toBe('2026-11-29');
    key('ArrowUp');
    key('ArrowUp');
    expect(focused()).toBe('2026-11-15');
    key('Home');
    expect(focused()).toBe('2026-11-15'); // a Sunday
    key('End');
    expect(focused()).toBe('2026-11-21'); // the Saturday
  });

  it('moves a month with Page Up / Down and a year with Shift', () => {
    start('en');
    key('PageDown');
    expect(focused()).toBe('2026-12-22');
    expect(el().textContent).toContain('December 2026');
    key('PageUp', { shiftKey: true });
    expect(focused()).toBe('2025-12-22');
    key('PageDown', { shiftKey: true });
    key('PageUp');
    expect(focused()).toBe('2026-11-22');
  });

  it('chooses the focused day with Enter or Space', () => {
    start('en');
    key('ArrowRight');
    key('Enter');
    expect(host.value()).toBe('2026-11-23');
    expect(host.chosen).toEqual(['2026-11-23']);
    key('ArrowRight');
    key(' ');
    expect(host.value()).toBe('2026-11-24');
    expect(cell('2026-11-24').getAttribute('aria-selected')).toBe('true');
  });

  it('disables days outside min / max and keeps focus inside them', () => {
    start('en');
    host.min.set('2026-11-20');
    host.max.set('2026-11-25');
    fixture.detectChanges();
    expect(cell('2026-11-19').getAttribute('aria-disabled')).toBe('true');
    expect(cell('2026-11-20').getAttribute('aria-disabled')).toBeNull();
    cell('2026-11-26').click();
    fixture.detectChanges();
    expect(host.value()).toBe('2026-11-22');
    key('ArrowDown');
    expect(focused()).toBe('2026-11-25');
    key('PageUp');
    expect(focused()).toBe('2026-11-20');
  });

  it('chooses a range: start, then end (reversed clicks are swapped), with the span highlighted', () => {
    start('en');
    host.mode.set('range');
    fixture.detectChanges();
    cell('2026-11-20').click();
    fixture.detectChanges();
    expect(host.range()).toEqual({ from: '2026-11-20', to: null });
    expect(el().querySelector('[role="status"]')).not.toBeNull();
    cell('2026-11-10').click();
    fixture.detectChanges();
    expect(host.range()).toEqual({ from: '2026-11-10', to: '2026-11-20' });
    expect(host.completed).toEqual([{ from: '2026-11-10', to: '2026-11-20' }]);
    expect(cell('2026-11-10').getAttribute('aria-selected')).toBe('true');
    expect(cell('2026-11-20').getAttribute('aria-selected')).toBe('true');
    expect(cell('2026-11-15').classList).toContain('in-range');
    expect(cell('2026-11-21').classList).not.toContain('in-range');
  });

  it('previews the end of a range under the pointer', () => {
    start('en');
    host.mode.set('range');
    host.range.set({ from: '2026-11-10', to: null });
    fixture.detectChanges();
    cell('2026-11-14').dispatchEvent(new MouseEvent('mouseenter'));
    fixture.detectChanges();
    expect(cell('2026-11-12').classList).toContain('in-range');
    expect(cell('2026-11-16').classList).not.toContain('in-range');
  });

  it('writes days in the chosen digits', () => {
    start('ar');
    prefs.setDigitStyle('ArabicIndic');
    fixture.detectChanges();
    expect(cell('2026-11-22').querySelector('.num')!.textContent!.trim()).toBe('٢٢');
  });

  it('shows the Hijri day in each cell and the Hijri months in the header when asked', () => {
    start('ar');
    expect(el().querySelector('.h')).toBeNull();
    host.hijri.set(true);
    fixture.detectChanges();
    expect(cell('2026-11-22').querySelector('.h')!.textContent!.trim()).toBe('12');
    expect(el().querySelector('.hijri-title')!.textContent).toContain('جمادى الآخرة');
    expect(cell('2026-11-22').getAttribute('aria-label')).toContain('1448');
  });
});

describe('calendar date helpers', () => {
  it('parses only real days', () => {
    expect(toIsoDate(parseIsoDate('2026-02-28')!)).toBe('2026-02-28');
    expect(parseIsoDate('2026-02-30')).toBeNull();
    expect(parseIsoDate('22/11/2026')).toBeNull();
  });

  it('keeps the day within the month when adding months', () => {
    expect(toIsoDate(addMonths(parseIsoDate('2026-01-31')!, 1))).toBe('2026-02-28');
    expect(toIsoDate(addMonths(parseIsoDate('2024-01-31')!, 1))).toBe('2024-02-29');
  });

  it('finds the start of the week', () => {
    expect(toIsoDate(startOfWeek(parseIsoDate('2026-11-25')!, 6))).toBe('2026-11-21');
    expect(toIsoDate(startOfWeek(parseIsoDate('2026-11-25')!, 0))).toBe('2026-11-22');
  });
});
