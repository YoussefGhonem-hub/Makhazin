import { ChangeDetectionStrategy, Component, booleanAttribute, computed, effect, forwardRef, inject, input, model, output, signal, untracked } from '@angular/core';
import { NG_VALUE_ACCESSOR } from '@angular/forms';
import type { CurrencyDto } from '../../core/api/api-accounting.types';
import type { TaxCodeDto, TaxKind } from '../../core/api/api-tax.types';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, RatePipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { Lookups } from '../lookups/lookups';
import { MkButton } from '../ui/button';
import { ValueControl } from '../ui/control';
import { Icon } from '../ui/icon/icon';
import { uniqueId } from '../ui/ids';
import { MkNumberInput } from '../ui/number-input';
import { MkOptionTemplate, MkSelectedTemplate, SelectOption } from '../ui/options';
import { MkSelect } from '../ui/select';
import { PICKER_STYLES } from './lookup-picker';

const today = () => new Date().toISOString().slice(0, 10);

/** The rate of a tax code on a date (its effective-dated periods, rule R9), or null. */
export function taxRateOn(code: Pick<TaxCodeDto, 'rates'>, date: string = today()): number | null {
  const period = code.rates.find((r) => r.validFrom <= date && (!r.validTo || r.validTo >= date));
  return period ? period.rate : null;
}

/**
 * One or several tax codes (P8) of the company's country, with their rate on the document date:
 * VAT, table tax, withholding, exempt or zero-rated. A sales or purchase line carries several
 * (`multiple`, value `string[]`); a setting carries one (value `string | null`). `kinds` keeps some.
 */
@Component({
  selector: 'mk-tax-code-picker',
  imports: [MkSelect, MkOptionTemplate],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => TaxCodePicker), multi: true }],
  template: `
    @if (readonly()) {
      <span class="mk-picker-text" [id]="inputId()">{{ chosenLabel() || '—' }}</span>
    } @else {
      <mk-select
        [inputId]="inputId()"
        [value]="value()"
        (valueChange)="choose($event)"
        [options]="options()"
        [multiple]="multiple()"
        [clearable]="!multiple()"
        filter
        [placeholder]="placeholder() ?? i18n.t('pickers.tax.placeholder')"
        [ariaLabel]="ariaLabel()"
        [disabled]="isDisabled()"
        [maxChips]="2"
        (closed)="touch()"
      >
        <ng-template mkOption let-option>
          <span class="mk-picker-option">
            <bdi dir="ltr" class="code">{{ option.label }}</bdi>
            <span class="name">{{ option.hint }}</span>
            @if (rateText($any(option.value)); as rate) {
              <span class="detail"><bdi dir="ltr">{{ rate }}</bdi></span>
            }
          </span>
        </ng-template>
      </mk-select>
    }
  `,
  styles: PICKER_STYLES,
})
export class TaxCodePicker extends ValueControl<string | string[] | null> {
  protected readonly i18n = inject(I18n);
  private readonly lookups = inject(Lookups);
  private readonly context = inject(BranchContext);

  readonly value = model<string | string[] | null>(null);
  readonly inputId = input(uniqueId('mk-tax'));
  readonly multiple = input(false, { transform: booleanAttribute });
  /** The country whose codes are listed; defaults to the company's. */
  readonly country = input<string | null>(null);
  /** The rates shown are the ones on this date (the document date). */
  readonly date = input<string | null>(null);
  readonly kinds = input<readonly TaxKind[] | null>(null);
  readonly placeholder = input<string | null>(null);
  readonly ariaLabel = input<string | null>(null);
  readonly readonly = input(false, { transform: booleanAttribute });
  /** The chosen codes. */
  readonly picked = output<TaxCodeDto[]>();

  private readonly codes = signal<TaxCodeDto[]>([]);
  private readonly countryCode = computed(() => this.country() ?? this.context.company()?.country ?? null);
  protected readonly visible = computed(() => {
    const kinds = this.kinds();
    return this.codes().filter((c) => c.isActive && (!kinds?.length || kinds.includes(c.kind)));
  });
  // The code is the label: the chips of several codes stay short in a line cell; the name is the hint.
  protected readonly options = computed<SelectOption<string>[]>(() => this.visible().map((c) => ({ value: c.id, label: c.code, hint: this.i18n.name(c) })));
  protected readonly chosenLabel = computed(() => {
    const ids = this.ids(this.value());
    return this.codes()
      .filter((c) => ids.includes(c.id))
      .map((c) => c.code)
      .join(' + ');
  });

  constructor() {
    super();
    effect(() => {
      const country = this.countryCode();
      untracked(() => void this.lookups.taxCodes(country).then((list) => this.codes.set(list), () => this.codes.set([])));
    });
  }

  protected rateText(id: string): string | null {
    const code = this.codes().find((c) => c.id === id);
    if (!code) return null;
    const rate = taxRateOn(code, this.date() ?? today());
    if (rate === null) return null;
    return code.rateKind === 'Percent' ? `${rate}%` : String(rate);
  }

  protected choose(value: unknown): void {
    const next = (this.multiple() ? (Array.isArray(value) ? value : []) : (value ?? null)) as string | string[] | null;
    this.commit(next);
    const ids = this.ids(next);
    this.picked.emit(this.codes().filter((c) => ids.includes(c.id)));
  }

  private ids(value: string | string[] | null): string[] {
    return Array.isArray(value) ? value : value ? [value] : [];
  }

  protected override normalize(value: string | string[] | null): string | string[] | null {
    if (this.multiple()) return Array.isArray(value) ? value : value ? [value] : [];
    return value ?? null;
  }
}

/** A currency (P5): the company's base currency and the others in use. The value is the ISO code. */
@Component({
  selector: 'mk-currency-picker',
  imports: [MkSelect, MkOptionTemplate, MkSelectedTemplate],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => CurrencyPicker), multi: true }],
  template: `
    @if (readonly()) {
      <span class="mk-picker-text" [id]="inputId()"><bdi dir="ltr" class="code">{{ value() || '—' }}</bdi></span>
    } @else {
      <mk-select
        [inputId]="inputId()"
        [value]="value()"
        (valueChange)="choose($any($event))"
        [options]="options()"
        filter
        [placeholder]="placeholder() ?? i18n.t('pickers.currency.placeholder')"
        [ariaLabel]="ariaLabel()"
        [disabled]="isDisabled()"
        (closed)="touch()"
      >
        <ng-template mkOption let-option>
          <span class="mk-picker-option">
            <bdi dir="ltr" class="code">{{ option.value }}</bdi>
            <span class="name">{{ option.label }}</span>
          </span>
        </ng-template>
        <ng-template mkSelected let-option>
          <span class="mk-picker-selected"><bdi dir="ltr" class="code">{{ option.value }}</bdi><span class="name">{{ option.label }}</span></span>
        </ng-template>
      </mk-select>
    }
  `,
  styles: PICKER_STYLES,
})
export class CurrencyPicker extends ValueControl<string | null> {
  protected readonly i18n = inject(I18n);
  private readonly lookups = inject(Lookups);

  readonly value = model<string | null>(null);
  readonly inputId = input(uniqueId('mk-currency'));
  readonly placeholder = input<string | null>(null);
  readonly ariaLabel = input<string | null>(null);
  readonly readonly = input(false, { transform: booleanAttribute });
  readonly picked = output<CurrencyDto | null>();

  private readonly currencies = signal<CurrencyDto[]>([]);
  protected readonly options = computed<SelectOption<string>[]>(() =>
    this.currencies()
      .filter((c) => c.isActive || c.code === this.value())
      .map((c) => ({ value: c.code, label: this.i18n.name(c) })),
  );

  constructor() {
    super();
    void this.lookups.currencies().then((list) => this.currencies.set(list), () => this.currencies.set([]));
  }

  protected choose(code: string | null): void {
    this.commit(code);
    this.picked.emit(this.currencies().find((c) => c.code === code) ?? null);
  }
}

/**
 * The exchange rate of a document (rule R7: every document stores its currency and rate). It fills
 * itself with the company's rate for the currency on the document date (`GET
 * /api/accounting/rates/lookup`) whenever the currency or the date changes, until the user types
 * their own; "Use the day's rate" brings the default back. In the base currency it is 1 and locked.
 *
 * ```html
 * <mk-exchange-rate inputId="rate" formControlName="exchangeRate" [currency]="form.value.currencyCode" [date]="form.value.documentDate" />
 * ```
 */
@Component({
  selector: 'mk-exchange-rate',
  imports: [MkNumberInput, MkButton, Icon, TranslatePipe, RatePipe, DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => ExchangeRateField), multi: true }],
  template: `
    @if (readonly()) {
      <span class="mk-picker-text" [id]="inputId()"><bdi dir="ltr">{{ value() | mkRate }}</bdi></span>
    } @else {
      <mk-number-input
        [inputId]="inputId()"
        [value]="value()"
        (valueChange)="typed($event)"
        [fractionDigits]="8"
        [min]="0"
        [useGrouping]="false"
        [readonly]="isBase()"
        [disabled]="isDisabled()"
        [ariaLabel]="ariaLabel()"
        (focusout)="touch()"
      />
      <span class="note" aria-live="polite">
        @if (isBase()) {
          {{ 'pickers.rate.base' | t }}
        } @else if (loading()) {
          {{ 'ui.loading' | t }}
        } @else if (edited() && suggested() !== null) {
          <button type="button" mkButton="text" size="sm" (click)="useDefault()"><mk-icon name="undo" [size]="16" />{{ 'pickers.rate.useDefault' | t: { rate: (suggested() | mkRate) } }}</button>
        } @else if (suggested() !== null) {
          {{ 'pickers.rate.ofDate' | t: { date: (dateValue() | mkDate) } }}
        } @else if (currency()) {
          <span class="warn">{{ 'pickers.rate.none' | t: { date: (dateValue() | mkDate) } }}</span>
        }
      </span>
    }
  `,
  styles: [
    PICKER_STYLES,
    `
      .note { display: block; min-block-size: 18px; margin-block-start: 4px; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
      .note .mk-btn { margin-inline-start: -8px; }
      .warn { color: var(--mk-tertiary); }
    `,
  ],
})
export class ExchangeRateField extends ValueControl<number | null> {
  private readonly lookups = inject(Lookups);
  private readonly context = inject(BranchContext);

  readonly value = model<number | null>(null);
  readonly inputId = input(uniqueId('mk-rate'));
  readonly currency = input<string | null>(null);
  readonly date = input<string | null>(null);
  readonly companyId = input<string | null>(null);
  /** The company's base currency; defaults to the one of the branch the user works in. */
  readonly baseCurrency = input<string | null>(null);
  readonly ariaLabel = input<string | null>(null);
  readonly readonly = input(false, { transform: booleanAttribute });
  /** Starts as edited (a saved document keeps its own rate until the currency or date changes). */
  readonly keep = input(false, { transform: booleanAttribute });

  protected readonly suggested = signal<number | null>(null);
  protected readonly loading = signal(false);
  protected readonly edited = signal(false);
  private sequence = 0;
  private first = true;

  private readonly company = computed(() => this.companyId() ?? this.context.company()?.id ?? null);
  protected readonly base = computed(() => this.baseCurrency() ?? this.context.company()?.baseCurrency ?? null);
  protected readonly isBase = computed(() => !!this.currency() && this.currency() === this.base());
  protected readonly dateValue = computed(() => this.date() ?? today());

  constructor() {
    super();
    effect(() => {
      const currency = this.currency();
      const date = this.dateValue();
      const company = this.company();
      const base = this.base();
      untracked(() => void this.refresh(currency, date, company, base));
    });
  }

  protected typed(rate: number | null): void {
    this.edited.set(rate !== this.suggested());
    this.commit(rate);
  }

  protected useDefault(): void {
    this.edited.set(false);
    this.commit(this.suggested());
  }

  private lastCurrency: string | null = null;

  private async refresh(currency: string | null, date: string, company: string | null, base: string | null): Promise<void> {
    const keep = this.first && this.keep() && this.value() !== null;
    // A rate typed for another currency means nothing for this one.
    if (!this.first && currency !== this.lastCurrency) this.edited.set(false);
    this.first = false;
    this.lastCurrency = currency;
    const sequence = ++this.sequence;
    if (!currency) {
      this.suggested.set(null);
      return;
    }
    if (currency === base) {
      this.suggested.set(1);
      this.edited.set(false);
      if (this.value() !== 1) this.commit(1);
      return;
    }
    if (!company) return;
    this.loading.set(true);
    try {
      const found = await this.lookups.rate(company, currency, date);
      if (sequence !== this.sequence) return;
      this.suggested.set(found.rate ?? null);
      if (keep) {
        this.edited.set(this.value() !== found.rate);
      } else if (!this.edited() && found.rate !== null && found.rate !== undefined && this.value() !== found.rate) {
        this.commit(found.rate);
      }
    } catch {
      if (sequence === this.sequence) this.suggested.set(null);
    } finally {
      if (sequence === this.sequence) this.loading.set(false);
    }
  }
}
