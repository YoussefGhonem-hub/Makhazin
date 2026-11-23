import { Dialog, DialogRef } from '@angular/cdk/dialog';
import {
  OverlayRef,
  createFlexibleConnectedPositionStrategy,
  createGlobalPositionStrategy,
  createOverlayRef,
  createRepositionScrollStrategy,
} from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';
import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Directive,
  ElementRef,
  Injector,
  TemplateRef,
  ViewContainerRef,
  afterNextRender,
  booleanAttribute,
  computed,
  forwardRef,
  inject,
  input,
  model,
  signal,
  viewChild,
} from '@angular/core';
import { AbstractControl, NG_VALIDATORS, NG_VALUE_ACCESSOR, ValidationErrors, Validator } from '@angular/forms';
import { Subscription } from 'rxjs';
import { formatDate, toWesternDigits } from '../../core/i18n/format';
import { CalendarSettings, formatHijri } from '../../core/i18n/hijri';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { PreferencesService } from '../../core/theme/preferences.service';
import { ThemeService } from '../../core/theme/theme.service';
import { MkButton } from './button';
import { uniqueId } from './ids';
import { DateRange, MkCalendar, addDays, clampIso, firstDayOfWeek, parseIsoDate, startOfWeek, toIsoDate, todayIso } from './calendar';
import { ValueControl } from './control';
import { Icon } from './icon/icon';
import { leave } from './overlay-motion';
import { BELOW_START } from './popover';

// ---------------------------------------------------------------------------------------------
// Typed text → dates. Both Western and Arabic-Indic digits; day-first (d/M/yyyy, as written in
// Egypt and Saudi Arabia) or ISO (yyyy-MM-dd).
// ---------------------------------------------------------------------------------------------

const BIDI_MARKS = /[‎‏؜‪-‮⁦-⁩]/g;

/** The ISO day in `text`; null when empty, undefined when it is not a date. */
export function parseDateText(text: string): string | null | undefined {
  const clean = toWesternDigits(text).replace(BIDI_MARKS, '').replace(/[٫،]/g, '/').trim();
  if (!clean) return null;
  let year: number;
  let month: number;
  let day: number;
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(clean);
  const dayFirst = /^(\d{1,2})[-/.\s](\d{1,2})[-/.\s](\d{2}|\d{4})$/.exec(clean);
  if (iso) [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (dayFirst) {
    [day, month, year] = [Number(dayFirst[1]), Number(dayFirst[2]), Number(dayFirst[3])];
    if (year < 100) year += 2000;
  } else return undefined;
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return undefined;
  return toIsoDate(date);
}

/** "1/11/2026 – 30/11/2026" (also " - ", "to", «إلى»); null when empty, undefined when unreadable. */
export function parseRangeText(text: string): DateRange | null | undefined {
  const clean = text.replace(BIDI_MARKS, '').trim();
  if (!clean) return null;
  const parts = clean
    .split(/\s*[–—]\s*|\s+-\s+|\s+to\s+|\s+(?:إلى|الى)\s+/i)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 1 || parts.length > 2) return undefined;
  const from = parseDateText(parts[0]);
  const to = parts[1] === undefined ? null : parseDateText(parts[1]);
  if (!from || to === undefined) return undefined;
  return to && to < from ? { from: to, to: from } : { from, to };
}

const toLocalDate = (iso: string | null | undefined) => parseIsoDate(iso ?? null);

/**
 * The shared part of the date fields: the field box with a text input and a calendar button, the
 * calendar in a panel under the field on desktop or a bottom sheet on touch, typed-text parsing
 * with a validator (`INVALID_FORMAT`, `OUT_OF_RANGE`), and the Hijri line.
 */
@Directive()
abstract class DateFieldBase<T> extends ValueControl<T> implements Validator {
  protected readonly dialog = inject(Dialog);
  protected readonly injector = inject(Injector);
  private readonly viewContainer = inject(ViewContainerRef);
  protected readonly theme = inject(ThemeService);
  protected readonly i18n = inject(I18n);
  protected readonly prefs = inject(PreferencesService);
  private readonly settings = inject(CalendarSettings);
  protected readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  readonly inputId = input(uniqueId('mk-date'));
  /** Earliest and latest days that can be chosen, 'yyyy-MM-dd'. */
  readonly min = input<string | null>(null);
  readonly max = input<string | null>(null);
  readonly placeholder = input('');
  readonly ariaLabel = input<string | null>(null);
  readonly clearable = input(true, { transform: booleanAttribute });
  readonly readonly = input(false, { transform: booleanAttribute });
  /** Show the Hijri line; null follows the company (Saudi companies, CalendarSettings). */
  readonly hijri = input<boolean | null>(null);

  readonly open = signal(false);
  /** Whether the open calendar is a bottom sheet (touch). */
  protected readonly sheet = signal(false);
  protected readonly panelId = uniqueId('mk-date-panel');
  protected readonly sheetTitleId = uniqueId('mk-date-title');
  protected readonly hijriId = uniqueId('mk-date-hijri');
  protected readonly typed = signal<string | null>(null);
  protected readonly textError = signal<'INVALID_FORMAT' | 'OUT_OF_RANGE' | null>(null);

  protected abstract readonly panel: () => TemplateRef<unknown>;
  protected abstract readonly toggleButton: () => ElementRef<HTMLButtonElement>;

  protected readonly hijriOn = computed(() => this.hijri() ?? this.settings.hijri());
  protected readonly text = computed(() => this.typed() ?? this.format(this.value()));
  protected readonly hijriText = computed(() => (this.hijriOn() ? this.hijriLine(this.value()) : ''));
  protected readonly hasValue = computed(() => !this.isEmpty(this.value()));
  protected readonly describedByAll = computed(() => [this.describedBy(), this.hijriText() ? this.hijriId : null].filter(Boolean).join(' ') || null);

  private overlay: OverlayRef | null = null;
  private sheetRef: DialogRef<unknown, unknown> | null = null;
  private subscriptions: Subscription[] = [];
  private validatorChange: () => void = () => undefined;

  protected abstract format(value: T): string;
  protected abstract parse(text: string): T | undefined;
  protected abstract hijriLine(value: T): string;
  protected abstract isEmpty(value: T): boolean;
  protected abstract emptyValue(): T;
  protected abstract outOfRange(value: T): boolean;
  /** Called when the calendar opens (copy the value into the calendar's working state). */
  protected abstract prepare(): void;

  constructor() {
    super();
    inject(DestroyRef).onDestroy(() => this.dispose());
  }

  // Validator: what was typed must be a date inside min / max.
  validate(control: AbstractControl): ValidationErrors | null {
    const error = this.textError();
    if (error) return { [error]: true };
    const value = control.value as T;
    return !this.isEmpty(value) && this.outOfRange(value) ? { OUT_OF_RANGE: true } : null;
  }

  registerOnValidatorChange(fn: () => void): void {
    this.validatorChange = fn;
  }

  protected setTextError(error: 'INVALID_FORMAT' | 'OUT_OF_RANGE' | null): void {
    if (this.textError() === error) return;
    this.textError.set(error);
    this.validatorChange();
  }

  protected onInput(text: string): void {
    this.typed.set(text);
    if (this.textError()) this.setTextError(null);
  }

  /** Reads what was typed (on blur and Enter). */
  protected commitTyped(): void {
    const typed = this.typed();
    if (typed === null) return;
    const parsed = this.parse(typed);
    if (parsed === undefined) {
      this.setTextError('INVALID_FORMAT');
      return;
    }
    if (!this.isEmpty(parsed) && this.outOfRange(parsed)) {
      this.setTextError('OUT_OF_RANGE');
      return;
    }
    this.typed.set(null);
    this.setTextError(null);
    this.commit(parsed);
  }

  protected onBlur(event: FocusEvent): void {
    this.commitTyped();
    if (!this.open() && !this.host.contains(event.relatedTarget as Node)) this.touch();
  }

  protected onInputKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      this.commitTyped();
    } else if (event.key === 'ArrowDown' && (event.altKey || !this.typed())) {
      event.preventDefault();
      this.show();
    }
  }

  clear(): void {
    this.typed.set(null);
    this.setTextError(null);
    this.commit(this.emptyValue());
    this.host.querySelector<HTMLInputElement>('input')?.focus();
  }

  toggle(): void {
    if (this.open()) this.close();
    else this.show();
  }

  show(): void {
    if (this.open() || this.isDisabled() || this.readonly()) return;
    this.commitTyped();
    this.prepare();
    if (this.theme.density() === 'touch') this.showSheet();
    else this.showPanel();
    this.open.set(true);
  }

  private showPanel(): void {
    const box = this.host.querySelector<HTMLElement>('.box')!;
    const strategy = createFlexibleConnectedPositionStrategy(this.injector, box).withPositions(BELOW_START).withViewportMargin(8).withPush(true);
    this.sheet.set(false);
    this.overlay = createOverlayRef(this.injector, {
      positionStrategy: strategy,
      scrollStrategy: createRepositionScrollStrategy(this.injector),
      direction: this.theme.dir(),
    });
    this.overlay.attach(new TemplatePortal(this.panel(), this.viewContainer, { sheet: false }));
    this.subscriptions = [
      this.overlay.outsidePointerEvents().subscribe((event) => {
        if (!box.contains(event.target as Node)) this.close(false);
      }),
      this.overlay.keydownEvents().subscribe((event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          this.close();
        }
      }),
    ];
    this.focusCalendar(this.overlay.overlayElement);
  }

  private showSheet(): void {
    this.sheet.set(true);
    const ref = this.dialog.open(this.panel(), {
      viewContainerRef: this.viewContainer,
      templateContext: { sheet: true },
      role: 'dialog',
      ariaLabelledBy: this.sheetTitleId,
      ariaModal: true,
      width: '100%',
      maxWidth: '640px',
      positionStrategy: createGlobalPositionStrategy(this.injector).centerHorizontally().bottom('0'),
      direction: this.theme.dir(),
      panelClass: 'mk-sheet-pane',
      backdropClass: 'mk-backdrop',
      disableClose: true,
      autoFocus: false,
      restoreFocus: true,
    });
    this.sheetRef = ref;
    this.subscriptions = [
      ref.backdropClick.subscribe(() => this.close()),
      ref.keydownEvents.subscribe((event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          this.close();
        }
      }),
      ref.closed.subscribe(() => {
        if (this.sheetRef === ref) this.afterClose();
      }),
    ];
    this.focusCalendar(ref.overlayRef.overlayElement);
  }

  private focusCalendar(root: HTMLElement): void {
    afterNextRender(() => root.querySelector<HTMLElement>('td[tabindex="0"]')?.focus({ preventScroll: true }), { injector: this.injector });
  }

  /** Closes the calendar; `restoreFocus` puts focus back on the calendar button. */
  close(restoreFocus = true): void {
    if (!this.open()) return;
    const overlay = this.overlay;
    const sheet = this.sheetRef;
    const hadFocus = !!(overlay ?? sheet?.overlayRef)?.overlayElement.contains(document.activeElement);
    this.subscriptions.forEach((s) => s.unsubscribe());
    this.subscriptions = [];
    this.open.set(false);
    if (overlay) {
      this.overlay = null;
      leave([overlay.overlayElement.querySelector('.mk-floating')], '--mk-fast-exit', () => overlay.dispose());
      if (restoreFocus && hadFocus) this.toggleButton().nativeElement.focus({ preventScroll: true });
      this.touch();
    } else if (sheet) {
      this.sheetRef = null;
      leave([sheet.overlayRef.overlayElement.querySelector('.mk-dialog'), sheet.overlayRef.backdropElement], '--mk-normal-exit', () => sheet.close());
      this.touch();
    }
  }

  private afterClose(): void {
    this.sheetRef = null;
    this.open.set(false);
  }

  protected onPanelFocusOut(event: FocusEvent): void {
    if (this.sheet()) return;
    const next = event.relatedTarget as HTMLElement | null;
    if (!next || this.overlay?.overlayElement.contains(next) || this.host.contains(next) || next.closest?.('.cdk-overlay-container')) return;
    this.close(false);
  }

  private dispose(): void {
    this.subscriptions.forEach((s) => s.unsubscribe());
    this.overlay?.dispose();
    this.sheetRef?.close();
  }

  protected inRange(iso: string): boolean {
    return (!this.min() || iso >= this.min()!) && (!this.max() || iso <= this.max()!);
  }

  protected formatDay(iso: string | null | undefined): string {
    const date = toLocalDate(iso);
    return date ? formatDate(date, this.i18n.locale(), this.prefs.digitStyle()) : '';
  }

  protected hijriDay(iso: string | null | undefined): string {
    const date = toLocalDate(iso);
    return date ? formatHijri(date, this.i18n.locale(), this.prefs.digitStyle()) : '';
  }
}

const FIELD_TEMPLATE = `
  <div class="mk-field-box box" [class.is-disabled]="isDisabled()" [class.is-invalid]="invalid() || !!textError()" [class.open]="open()">
    <input
      class="mk-field-box__input"
      type="text"
      autocomplete="off"
      [id]="inputId()"
      [value]="text()"
      [placeholder]="placeholder() || (placeholderKey | t)"
      [disabled]="isDisabled()"
      [readOnly]="readonly()"
      [attr.aria-label]="ariaLabel()"
      [attr.aria-describedby]="describedByAll()"
      [attr.aria-invalid]="invalid() || !!textError() || null"
      (input)="onInput($any($event.target).value)"
      (blur)="onBlur($event)"
      (keydown)="onInputKeydown($event)"
    />
    @if (clearable() && hasValue() && !isDisabled() && !readonly()) {
      <button type="button" class="mk-field-box__action" tabindex="-1" [attr.aria-label]="'ui.clear' | t" (click)="clear()">
        <mk-icon name="times" [size]="16" />
      </button>
    }
    <button
      #toggleButton
      type="button"
      class="mk-field-box__action"
      aria-haspopup="dialog"
      [attr.aria-expanded]="open()"
      [attr.aria-controls]="open() ? panelId : null"
      [attr.aria-label]="openKey | t"
      [disabled]="isDisabled() || readonly()"
      (click)="toggle()"
    >
      <mk-icon [name]="icon" [size]="18" />
    </button>
  </div>
  @if (hijriText()) {
    <span class="hijri" [id]="hijriId"><bdi>{{ hijriText() }}</bdi></span>
  }
`;

const FIELD_STYLES = `
  :host { display: block; min-inline-size: 0; }
  .box.open { border-color: var(--mk-primary); box-shadow: inset 0 0 0 calc(2px - var(--mk-field-border)) var(--mk-primary); }
  .hijri { display: block; margin-block-start: 4px; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
  .date-panel { padding: 12px; outline: none; }
  .sheet-body { display: grid; justify-items: center; gap: 12px; padding: 4px 16px 8px; }
  .sheet-body mk-calendar { inline-size: 100%; max-inline-size: calc(48px * 7); }
  .footer { display: flex; align-items: center; gap: 8px; margin-block-start: 8px; }
  .footer .spacer { flex: 1 1 auto; }
  .sheet-footer { display: flex; align-items: center; gap: 8px; padding: 8px 16px 16px; }
  .sheet-footer .spacer { flex: 1 1 auto; }
  .quick { display: flex; flex-wrap: wrap; gap: 6px; margin-block-end: 8px; max-inline-size: calc(34px * 7); }
  .sheet-body .quick { max-inline-size: none; justify-content: center; }
  .selection { margin: 0 0 4px; font: var(--mk-label-l); color: var(--mk-on-surface); text-align: center; }
`;

/**
 * A date field (value: 'yyyy-MM-dd' or null). Type a date (d/M/yyyy or yyyy-MM-dd, any digits) or
 * pick it in the calendar: under the field on desktop, a bottom sheet on touch. Saudi companies
 * also see the Hijri date under the field.
 *
 * ```html
 * <mk-field for="date" [label]="'samples.date' | t" [control]="form.controls.documentDate">
 *   <mk-date-picker inputId="date" formControlName="documentDate" [max]="today" />
 * </mk-field>
 * ```
 */
@Component({
  selector: 'mk-date-picker',
  imports: [MkCalendar, MkButton, Icon, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => MkDatePicker), multi: true },
    { provide: NG_VALIDATORS, useExisting: forwardRef(() => MkDatePicker), multi: true },
  ],
  host: { class: 'mk-date-picker' },
  template:
    FIELD_TEMPLATE +
    `
    <ng-template #panel let-sheet="sheet">
      @if (sheet) {
        <div class="mk-dialog mk-dialog--sheet" [id]="panelId">
          <div class="mk-dialog__header"><h2 [id]="sheetTitleId">{{ ariaLabel() || ('ui.date.calendar' | t) }}</h2></div>
          <div class="sheet-body">
            <mk-calendar [value]="value()" [min]="min()" [max]="max()" [hijri]="hijriOn()" (selected)="pick($event)" />
          </div>
          <div class="sheet-footer">
            <button type="button" mkButton="text" [disabled]="!inRange(today())" (click)="pick(today())">{{ 'ui.date.today' | t }}</button>
            <span class="spacer"></span>
            <button type="button" mkButton="text" (click)="close()">{{ 'common.cancel' | t }}</button>
          </div>
        </div>
      } @else {
        <div class="mk-floating date-panel" role="dialog" tabindex="-1" [id]="panelId" [attr.aria-label]="ariaLabel() || ('ui.date.calendar' | t)" (focusout)="onPanelFocusOut($event)">
          <mk-calendar [value]="value()" [min]="min()" [max]="max()" [hijri]="hijriOn()" (selected)="pick($event)" />
          <div class="footer">
            <button type="button" mkButton="text" size="sm" [disabled]="!inRange(today())" (click)="pick(today())">{{ 'ui.date.today' | t }}</button>
          </div>
        </div>
      }
    </ng-template>
  `,
  styles: FIELD_STYLES,
})
export class MkDatePicker extends DateFieldBase<string | null> {
  readonly value = model<string | null>(null);
  protected readonly panel = viewChild.required<TemplateRef<unknown>>('panel');
  protected readonly toggleButton = viewChild.required<ElementRef<HTMLButtonElement>>('toggleButton');
  protected readonly placeholderKey = 'ui.date.placeholder';
  protected readonly openKey = 'ui.date.open';
  protected readonly icon = 'calendar' as const;
  protected readonly today = todayIso;

  /** Chooses a day from the calendar (or Today) and closes. */
  pick(iso: string): void {
    if (!this.inRange(iso)) return;
    this.typed.set(null);
    this.setTextError(null);
    if (iso !== this.value()) this.commit(iso);
    this.close();
  }

  protected prepare(): void {
    // The calendar reads the value directly.
  }

  protected format(value: string | null): string {
    return this.formatDay(value);
  }

  protected parse(text: string): string | null | undefined {
    return parseDateText(text);
  }

  protected hijriLine(value: string | null): string {
    return this.hijriDay(value);
  }

  protected isEmpty(value: string | null): boolean {
    return !value;
  }

  protected emptyValue(): string | null {
    return null;
  }

  protected outOfRange(value: string | null): boolean {
    return !!value && !this.inRange(value);
  }

  protected override normalize(value: string | null): string | null {
    if (!value) return null;
    return parseIsoDate(String(value).slice(0, 10)) ? String(value).slice(0, 10) : null;
  }
}

type QuickRange = 'today' | 'thisWeek' | 'thisMonth' | 'lastMonth' | 'thisYear';

/**
 * A date-range field (value: `{ from, to }` with 'yyyy-MM-dd' ends, or null). Type
 * "1/11/2026 – 30/11/2026" or pick the start and the end in the calendar; quick ranges (today,
 * this week, this month, last month, this year) fill both. On desktop the second date closes it;
 * the touch sheet has Cancel / Done.
 *
 * ```html
 * <mk-date-range-picker inputId="period" formControlName="period" />
 * ```
 */
@Component({
  selector: 'mk-date-range-picker',
  imports: [MkCalendar, MkButton, Icon, TranslatePipe, NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => MkDateRangePicker), multi: true },
    { provide: NG_VALIDATORS, useExisting: forwardRef(() => MkDateRangePicker), multi: true },
  ],
  host: { class: 'mk-date-range-picker' },
  template:
    FIELD_TEMPLATE +
    `
    <ng-template #quickTpl>
      @if (quickRanges()) {
        <div class="quick" role="group" [attr.aria-label]="'ui.date.quickRanges' | t">
          @for (quick of quicks; track quick) {
            <button type="button" mkButton="outlined" size="sm" (click)="applyQuick(quick)">{{ 'ui.date.' + quick | t }}</button>
          }
        </div>
      }
    </ng-template>
    <ng-template #panel let-sheet="sheet">
      @if (sheet) {
        <div class="mk-dialog mk-dialog--sheet" [id]="panelId">
          <div class="mk-dialog__header"><h2 [id]="sheetTitleId">{{ ariaLabel() || ('ui.date.calendarRange' | t) }}</h2></div>
          <div class="sheet-body">
            <p class="selection" aria-live="polite"><bdi>{{ draftText() }}</bdi></p>
            <ng-container *ngTemplateOutlet="quickTpl" />
            <mk-calendar mode="range" [(range)]="draft" [min]="min()" [max]="max()" [hijri]="hijriOn()" />
          </div>
          <div class="sheet-footer">
            <span class="spacer"></span>
            <button type="button" mkButton="text" (click)="close()">{{ 'common.cancel' | t }}</button>
            <button type="button" mkButton="filled" [disabled]="!draft()?.from" (click)="done()">{{ 'common.done' | t }}</button>
          </div>
        </div>
      } @else {
        <div class="mk-floating date-panel" role="dialog" tabindex="-1" [id]="panelId" [attr.aria-label]="ariaLabel() || ('ui.date.calendarRange' | t)" (focusout)="onPanelFocusOut($event)">
          <ng-container *ngTemplateOutlet="quickTpl" />
          <mk-calendar mode="range" [(range)]="draft" [min]="min()" [max]="max()" [hijri]="hijriOn()" (rangeComplete)="apply($event)" />
        </div>
      }
    </ng-template>
  `,
  styles: FIELD_STYLES,
})
export class MkDateRangePicker extends DateFieldBase<DateRange | null> {
  readonly value = model<DateRange | null>(null);
  /** Shows the quick range buttons in the calendar. */
  readonly quickRanges = input(true, { transform: booleanAttribute });
  protected readonly panel = viewChild.required<TemplateRef<unknown>>('panel');
  protected readonly toggleButton = viewChild.required<ElementRef<HTMLButtonElement>>('toggleButton');
  protected readonly placeholderKey = 'ui.date.rangePlaceholder';
  protected readonly openKey = 'ui.date.openRange';
  protected readonly icon = 'calendar-range' as const;
  protected readonly quicks: readonly QuickRange[] = ['today', 'thisWeek', 'thisMonth', 'lastMonth', 'thisYear'];

  /** The span being chosen in the open calendar. */
  protected readonly draft = signal<DateRange | null>(null);
  protected readonly draftText = computed(() => this.format(this.draft()) || this.i18n.t('ui.date.chooseStart'));

  protected prepare(): void {
    this.draft.set(this.value() ? { ...this.value()! } : null);
  }

  /** Both ends chosen (desktop): take them and close. */
  apply(range: DateRange): void {
    this.typed.set(null);
    this.setTextError(null);
    this.commit({ ...range });
    this.close();
  }

  protected done(): void {
    const draft = this.draft();
    if (draft?.from) this.apply({ from: draft.from, to: draft.to ?? draft.from });
  }

  /** The days a quick range stands for, today being `today`. */
  quickRange(quick: QuickRange, today = parseIsoDate(todayIso())!): DateRange {
    const y = today.getFullYear();
    const m = today.getMonth();
    switch (quick) {
      case 'today':
        return { from: toIsoDate(today), to: toIsoDate(today) };
      case 'thisWeek': {
        const start = startOfWeek(today, firstDayOfWeek(this.i18n.locale()));
        return { from: toIsoDate(start), to: toIsoDate(addDays(start, 6)) };
      }
      case 'thisMonth':
        return { from: toIsoDate(new Date(y, m, 1)), to: toIsoDate(new Date(y, m + 1, 0)) };
      case 'lastMonth':
        return { from: toIsoDate(new Date(y, m - 1, 1)), to: toIsoDate(new Date(y, m, 0)) };
      case 'thisYear':
        return { from: toIsoDate(new Date(y, 0, 1)), to: toIsoDate(new Date(y, 11, 31)) };
    }
  }

  protected applyQuick(quick: QuickRange): void {
    const range = this.quickRange(quick);
    const from = clampIso(range.from!, this.min(), this.max());
    const to = clampIso(range.to!, this.min(), this.max());
    this.apply({ from, to });
  }

  protected format(value: DateRange | null): string {
    if (!value?.from && !value?.to) return '';
    return `${this.formatDay(value.from)} – ${this.formatDay(value.to)}`.trim();
  }

  protected parse(text: string): DateRange | null | undefined {
    return parseRangeText(text);
  }

  protected hijriLine(value: DateRange | null): string {
    if (!value?.from) return '';
    const from = this.hijriDay(value.from);
    const to = value.to ? this.hijriDay(value.to) : '';
    return to && to !== from ? `${from} – ${to}` : from;
  }

  protected isEmpty(value: DateRange | null): boolean {
    return !value?.from && !value?.to;
  }

  protected emptyValue(): DateRange | null {
    return null;
  }

  protected outOfRange(value: DateRange | null): boolean {
    return (!!value?.from && !this.inRange(value.from)) || (!!value?.to && !this.inRange(value.to));
  }

  /** Accepts `{ from, to }`, or the grid's 'from|to' text. */
  protected override normalize(value: DateRange | null): DateRange | null {
    if (!value) return null;
    if (typeof value === 'string') {
      const [from, to] = (value as string).split('|');
      return from || to ? { from: parseIsoDate(from) ? from : null, to: parseIsoDate(to) ? to : null } : null;
    }
    return { from: value.from ?? null, to: value.to ?? null };
  }
}
