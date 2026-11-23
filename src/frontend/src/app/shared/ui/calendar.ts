import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  booleanAttribute,
  computed,
  inject,
  input,
  linkedSignal,
  model,
  output,
  signal,
} from '@angular/core';
import { toDigits } from '../../core/i18n/format';
import { formatHijri, formatHijriSpan } from '../../core/i18n/hijri';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { PreferencesService } from '../../core/theme/preferences.service';
import { ThemeService } from '../../core/theme/theme.service';
import { MkIconButton } from './button';
import { uniqueId } from './ids';
import { Icon } from './icon/icon';

/** A span of days; either end may still be open while choosing. ISO 'yyyy-MM-dd' strings. */
export interface DateRange {
  from: string | null;
  to: string | null;
}

// ---------------------------------------------------------------------------------------------
// Day arithmetic on local dates. Values travel as 'yyyy-MM-dd' (the API's DateOnly); a Date here
// is always local midnight of that day, so no time zone can move it.
// ---------------------------------------------------------------------------------------------

export function parseIsoDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.slice(0, 10));
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d ? date : null;
}

export function toIsoDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** Moves by whole months, keeping the day where the month has it (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(date: Date, months: number): Date {
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return new Date(target.getFullYear(), target.getMonth(), Math.min(date.getDate(), last));
}

/** The first day of the week: Saturday in Arabic (Egypt and Saudi Arabia), Sunday in English. */
export function firstDayOfWeek(locale: 'ar' | 'en'): number {
  return locale === 'ar' ? 6 : 0;
}

export function startOfWeek(date: Date, firstDay: number): Date {
  return addDays(date, -((date.getDay() - firstDay + 7) % 7));
}

export function todayIso(): string {
  return toIsoDate(new Date());
}

/** Clamps an ISO day into [min, max] (ISO strings compare in date order). */
export function clampIso(iso: string, min: string | null, max: string | null): string {
  if (min && iso < min) return min;
  if (max && iso > max) return max;
  return iso;
}

interface Day {
  iso: string;
  text: string;
  hijri: string;
  label: string;
  outside: boolean;
  disabled: boolean;
  today: boolean;
  selected: boolean;
  inRange: boolean;
  rangeStart: boolean;
  rangeEnd: boolean;
}

const intlLocale = (locale: 'ar' | 'en') => (locale === 'ar' ? 'ar-EG' : 'en-US');

/**
 * A month grid (WAI-ARIA APG date picker grid): one tab stop on the focused day; the arrows move a
 * day or a week (mirrored in Arabic: Left is the next day), Home / End go to the start / end of
 * the week, Page Up / Page Down a month, with Shift a year; Enter or Space chooses. Today has
 * `aria-current="date"`, the chosen day(s) `aria-selected`, days outside min / max are disabled.
 * With `hijri`, each day shows its Hijri day under it and the header the Hijri months.
 *
 * ```html
 * <mk-calendar [(value)]="day" (selected)="close()" />
 * <mk-calendar mode="range" [(range)]="span" (rangeComplete)="close()" />
 * ```
 */
@Component({
  selector: 'mk-calendar',
  imports: [MkIconButton, Icon, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-calendar', '(keydown)': 'onKeydown($event)', '(mouseleave)': 'hover.set(null)' },
  template: `
    <div class="head">
      <button type="button" mkIconButton [label]="'ui.date.previousMonth' | t" (click)="moveMonth(-1)" [disabled]="!canGoBack()">
        <mk-icon name="chevron-left" />
      </button>
      <div class="titles">
        <span class="title" [id]="titleId" aria-live="polite"><bdi>{{ title() }}</bdi></span>
        @if (hijri()) {
          <span class="hijri-title"><bdi>{{ hijriTitle() }}</bdi></span>
        }
      </div>
      <button type="button" mkIconButton [label]="'ui.date.nextMonth' | t" (click)="moveMonth(1)" [disabled]="!canGoForward()">
        <mk-icon name="chevron-right" />
      </button>
    </div>
    <table role="grid" class="grid" [class.with-hijri]="hijri()" [attr.aria-labelledby]="titleId">
      <thead>
        <tr>
          @for (weekday of weekdays(); track $index) {
            <th scope="col" [attr.abbr]="weekday.long">
              <span aria-hidden="true">{{ weekday.short }}</span>
            </th>
          }
        </tr>
      </thead>
      @for (key of [monthKey()]; track key) {
        <tbody>
          @for (week of weeks(); track $index) {
            <tr>
              @for (day of week; track day.iso) {
                <td
                  [attr.data-date]="day.iso"
                  [attr.tabindex]="day.iso === activeIso() ? 0 : -1"
                  [attr.aria-selected]="day.selected"
                  [attr.aria-current]="day.today ? 'date' : null"
                  [attr.aria-disabled]="day.disabled || null"
                  [attr.aria-label]="day.label"
                  [class.outside]="day.outside"
                  [class.today]="day.today"
                  [class.selected]="day.selected"
                  [class.in-range]="day.inRange"
                  [class.range-start]="day.rangeStart"
                  [class.range-end]="day.rangeEnd"
                  [class.disabled]="day.disabled"
                  (click)="choose(day.iso)"
                  (mouseenter)="hover.set(day.iso)"
                  (focus)="active.set(day.iso)"
                >
                  <span class="cell">
                    <span class="num">{{ day.text }}</span>
                    @if (hijri()) {
                      <span class="h">{{ day.hijri }}</span>
                    }
                  </span>
                </td>
              }
            </tr>
          }
        </tbody>
      }
    </table>
    @if (mode() === 'range' && range()?.from && !range()?.to) {
      <p class="status" role="status">{{ 'ui.date.chooseEnd' | t }}</p>
    }
  `,
  styles: `
    :host { --cell: 44px; display: block; inline-size: calc(var(--cell) * 7); max-inline-size: 100%; user-select: none; }
    :host-context([data-density='desktop']) { --cell: 34px; }
    .head { display: flex; align-items: center; gap: 4px; margin-block-end: 4px; }
    .titles { flex: 1 1 auto; display: grid; justify-items: center; min-inline-size: 0; text-align: center; }
    .title { font: var(--mk-title-m); color: var(--mk-on-surface); }
    .hijri-title { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .grid { inline-size: 100%; border-collapse: collapse; table-layout: fixed; }
    th { block-size: 32px; padding: 0; font: var(--mk-label-m); color: var(--mk-on-surface-variant); text-align: center; }
    tbody { animation: mk-fade-in var(--mk-fast) var(--mk-ease-enter) both; }
    td { padding: 1px 0; text-align: center; cursor: pointer; outline: none; }
    .cell {
      position: relative;
      display: inline-grid;
      place-content: center;
      inline-size: calc(var(--cell) - 4px);
      block-size: calc(var(--cell) - 4px);
      border-radius: 999px;
      color: var(--mk-on-surface);
      font: var(--mk-body-m);
      font-variant-numeric: tabular-nums;
      line-height: 1.1;
      transition: background-color var(--mk-fast) var(--mk-ease-enter), color var(--mk-fast) var(--mk-ease-enter);
    }
    .with-hijri .cell { block-size: calc(var(--cell) + 2px); border-radius: 12px; }
    .h { font: var(--mk-label-s); color: var(--mk-on-surface-variant); }
    td:hover:not(.disabled) .cell { background: color-mix(in srgb, var(--mk-on-surface) 8%, transparent); }
    td:focus-visible .cell { outline: 2px solid var(--mk-primary); outline-offset: 1px; }
    td.outside .cell { color: var(--mk-on-surface-variant); opacity: 0.6; }
    td.today .cell { box-shadow: inset 0 0 0 1px var(--mk-primary); color: var(--mk-primary); font-weight: 600; }
    td.in-range { background: var(--mk-secondary-container); }
    td.in-range .cell { color: var(--mk-on-secondary-container); }
    td.range-start { border-start-start-radius: 999px; border-end-start-radius: 999px; }
    td.range-end { border-start-end-radius: 999px; border-end-end-radius: 999px; }
    td.selected .cell, td.range-start .cell, td.range-end .cell { background: var(--mk-primary); color: var(--mk-on-primary); opacity: 1; }
    td.selected .h, td.range-start .h, td.range-end .h { color: inherit; opacity: 0.85; }
    td.disabled { cursor: default; }
    td.disabled .cell { opacity: 0.35; text-decoration: line-through; }
    .status { margin: 8px 0 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); text-align: center; }
    :host-context([data-density='desktop']) .cell { border-radius: 6px; font: var(--mk-body-m); }
    :host-context([data-density='desktop']) td.range-start, :host-context([data-density='desktop']) td.range-end { border-radius: 0; }
    :host-context([data-density='desktop']) td.range-start { border-start-start-radius: 6px; border-end-start-radius: 6px; }
    :host-context([data-density='desktop']) td.range-end { border-start-end-radius: 6px; border-end-end-radius: 6px; }
    @media (prefers-reduced-motion: reduce) { tbody { animation: none; } .cell { transition: none; } }
  `,
})
export class MkCalendar {
  private readonly i18n = inject(I18n);
  private readonly prefs = inject(PreferencesService);
  private readonly theme = inject(ThemeService);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  readonly mode = input<'single' | 'range'>('single');
  /** The chosen day (single mode). */
  readonly value = model<string | null>(null);
  /** The chosen span (range mode). */
  readonly range = model<DateRange | null>(null);
  readonly min = input<string | null>(null);
  readonly max = input<string | null>(null);
  readonly hijri = input(false, { transform: booleanAttribute });
  /** A day was chosen (single mode). */
  readonly selected = output<string>();
  /** Both ends of the span are chosen (range mode). */
  readonly rangeComplete = output<DateRange>();

  protected readonly titleId = uniqueId('mk-calendar-title');
  protected readonly hover = signal<string | null>(null);

  /** The focused day; follows the value until the user moves. */
  readonly active = linkedSignal<string>(() => {
    const start = this.mode() === 'range' ? (this.range()?.to ?? this.range()?.from) : this.value();
    return clampIso(start && parseIsoDate(start) ? start : todayIso(), this.min(), this.max());
  });
  protected readonly activeIso = computed(() => this.active());
  private readonly activeDate = computed(() => parseIsoDate(this.active()) ?? new Date());
  protected readonly monthKey = computed(() => this.active().slice(0, 7));

  private readonly firstDay = computed(() => firstDayOfWeek(this.i18n.locale()));

  protected readonly title = computed(() =>
    new Intl.DateTimeFormat(intlLocale(this.i18n.locale()), {
      month: 'long',
      year: 'numeric',
      calendar: 'gregory',
      numberingSystem: this.prefs.digitStyle() === 'ArabicIndic' ? 'arab' : 'latn',
    }).format(this.activeDate()),
  );

  protected readonly hijriTitle = computed(() => {
    const date = this.activeDate();
    const first = new Date(date.getFullYear(), date.getMonth(), 1);
    const last = new Date(date.getFullYear(), date.getMonth() + 1, 0);
    return formatHijriSpan(first, last, this.i18n.locale(), this.prefs.digitStyle());
  });

  protected readonly weekdays = computed(() => {
    const locale = this.i18n.locale();
    const long = new Intl.DateTimeFormat(intlLocale(locale), { weekday: 'long' });
    const short = new Intl.DateTimeFormat(intlLocale(locale), { weekday: locale === 'ar' ? 'narrow' : 'short' });
    // 2026-11-22 is a Sunday (day 0).
    return Array.from({ length: 7 }, (_, i) => {
      const date = new Date(2026, 10, 22 + ((this.firstDay() + i) % 7));
      return { long: long.format(date), short: short.format(date) };
    });
  });

  protected readonly weeks = computed<Day[][]>(() => {
    const date = this.activeDate();
    const locale = this.i18n.locale();
    const digits = this.prefs.digitStyle();
    const hijri = this.hijri();
    const month = date.getMonth();
    const start = startOfWeek(new Date(date.getFullYear(), month, 1), this.firstDay());
    const today = todayIso();
    const [min, max] = [this.min(), this.max()];
    const mode = this.mode();
    const value = this.value();
    const range = this.range();
    // While the end is open, the hovered day previews it.
    let from = range?.from ?? null;
    let to = range?.to ?? (range?.from && this.hover() ? this.hover() : null);
    if (from && to && to < from) [from, to] = [to, from];
    const label = new Intl.DateTimeFormat(intlLocale(locale), {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      calendar: 'gregory',
      numberingSystem: digits === 'ArabicIndic' ? 'arab' : 'latn',
    });
    const weeks: Day[][] = [];
    for (let w = 0; w < 6; w++) {
      const week: Day[] = [];
      for (let d = 0; d < 7; d++) {
        const day = addDays(start, w * 7 + d);
        const iso = toIsoDate(day);
        const hijriText = hijri ? formatHijri(day, locale, digits, 'day') : '';
        const isStart = mode === 'range' && iso === from;
        const isEnd = mode === 'range' && iso === to;
        week.push({
          iso,
          text: toDigits(String(day.getDate()), digits),
          hijri: hijriText,
          label: label.format(day) + (hijri ? ` (${formatHijri(day, locale, digits)})` : ''),
          outside: day.getMonth() !== month,
          disabled: (!!min && iso < min) || (!!max && iso > max),
          today: iso === today,
          selected: mode === 'single' ? iso === value : iso === range?.from || iso === range?.to,
          inRange: mode === 'range' && !!from && !!to && iso >= from && iso <= to,
          rangeStart: isStart,
          rangeEnd: isEnd,
        });
      }
      weeks.push(week);
    }
    return weeks;
  });

  protected readonly canGoBack = computed(() => {
    const min = this.min();
    return !min || this.active().slice(0, 7) > min.slice(0, 7);
  });
  protected readonly canGoForward = computed(() => {
    const max = this.max();
    return !max || this.active().slice(0, 7) < max.slice(0, 7);
  });

  /** Moves focus to the focused day (after the grid rendered). */
  focusActive(): void {
    afterNextRender(() => this.host.querySelector<HTMLElement>('td[tabindex="0"]')?.focus({ preventScroll: true }), { injector: this.injector });
  }

  protected moveMonth(months: number): void {
    this.active.set(clampIso(toIsoDate(addMonths(this.activeDate(), months)), this.min(), this.max()));
  }

  protected onKeydown(event: KeyboardEvent): void {
    // Only the day cells navigate (the month buttons keep their own keys).
    if (!(event.target as HTMLElement).closest?.('td[data-date]')) return;
    const date = this.activeDate();
    const rtl = this.theme.rtl();
    let next: Date;
    switch (event.key) {
      case 'ArrowRight':
        next = addDays(date, rtl ? -1 : 1);
        break;
      case 'ArrowLeft':
        next = addDays(date, rtl ? 1 : -1);
        break;
      case 'ArrowDown':
        next = addDays(date, 7);
        break;
      case 'ArrowUp':
        next = addDays(date, -7);
        break;
      case 'Home':
        next = startOfWeek(date, this.firstDay());
        break;
      case 'End':
        next = addDays(startOfWeek(date, this.firstDay()), 6);
        break;
      case 'PageUp':
        next = addMonths(date, event.shiftKey ? -12 : -1);
        break;
      case 'PageDown':
        next = addMonths(date, event.shiftKey ? 12 : 1);
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        this.choose(this.active());
        return;
      default:
        return;
    }
    event.preventDefault();
    const iso = clampIso(toIsoDate(next), this.min(), this.max());
    this.active.set(iso);
    if (this.mode() === 'range') this.hover.set(iso);
    this.focusActive();
  }

  /** Chooses a day: the value in single mode; in range mode the start, then the end. */
  choose(iso: string): void {
    if ((this.min() && iso < this.min()!) || (this.max() && iso > this.max()!)) return;
    this.active.set(iso);
    if (this.mode() === 'single') {
      this.value.set(iso);
      this.selected.emit(iso);
      return;
    }
    const range = this.range();
    if (!range?.from || range.to) {
      this.range.set({ from: iso, to: null });
      this.focusActive();
      return;
    }
    const complete = iso < range.from ? { from: iso, to: range.from } : { from: range.from, to: iso };
    this.range.set(complete);
    this.hover.set(null);
    this.rangeComplete.emit(complete);
  }
}
