import { ChangeDetectionStrategy, Component, booleanAttribute, computed, input } from '@angular/core';
import type { TaxDocumentResult } from '../../core/api/api-tax.types';
import { currencyDecimals, roundTo } from '../../core/i18n/format';
import type { I18n } from '../../core/i18n/i18n.service';
import { MoneyPipe, NumberPipe, RatePipe, TranslatePipe } from '../../core/i18n/pipes';
import { TicketCard } from '../ui/ticket-card';

/** One tax of a document: VAT 14 %, table tax, withholding… (summed per tax code). */
export interface TaxTotal {
  /** The tax code (`VAT14`), shown LTR. */
  code: string;
  /** Its name in the current language. */
  label: string;
  /** Percent rate, when the code has one. */
  rate?: number | null;
  amount: number;
  /** Withholding reduces what is paid; it shows after the total. */
  withholding?: boolean;
}

/** Another line of the totals (freight, rounding, an advance applied). Its label is a translation key. */
export interface ExtraTotal {
  labelKey: string;
  amount: number;
}

/** The panel's figures from the tax engine's answer (`POST /api/tax/calculate`, or a saved document's taxes). */
export function totalsFromTaxResult(result: TaxDocumentResult, i18n: Pick<I18n, 'name'>): { subtotal: number; discount: number; taxes: TaxTotal[]; total: number } {
  return {
    subtotal: result.salesTotal ?? 0,
    discount: (result.discountTotal ?? 0) + (result.itemsDiscountTotal ?? 0) + (result.extraDiscount ?? 0),
    taxes: (result.taxes ?? []).map((t) => ({
      code: t.code.code,
      label: i18n.name(t.code),
      rate: t.code.rateKind === 'Percent' ? t.rate : null,
      amount: t.amount,
      withholding: t.isWithholding,
    })),
    total: result.total ?? 0,
  };
}

/**
 * The totals of a document (DESIGN §10.2): the pine hero ticket with subtotal, discounts, the taxes
 * per tax code, extra lines, the grand total in the stub, withholding and what is payable after it,
 * and — in a foreign currency — the base-currency equivalent at the document's rate.
 * `[hero]="false"` gives a plain card (a screen has at most one pine ticket).
 *
 * ```html
 * <mk-document-totals mkDocTotals [currency]="doc.currencyCode" [baseCurrency]="company.baseCurrency" [exchangeRate]="doc.exchangeRate"
 *   [subtotal]="doc.grossTotal" [discount]="doc.discountTotal" [taxes]="taxes()" [total]="doc.total" />
 * ```
 */
@Component({
  selector: 'mk-document-totals',
  imports: [TicketCard, TranslatePipe, MoneyPipe, NumberPipe, RatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-ticket-card [pine]="hero()">
      <dl class="lines">
        <div class="line">
          <dt>{{ 'totals.subtotal' | t }}</dt>
          <dd><bdi dir="ltr" class="mk-num">{{ subtotal() | mkMoney: currency() }}</bdi></dd>
        </div>
        @if (discount()) {
          <div class="line">
            <dt>{{ 'totals.discount' | t }}</dt>
            <dd><bdi dir="ltr" class="mk-num">{{ -discount() | mkMoney: currency() }}</bdi></dd>
          </div>
          <div class="line">
            <dt>{{ 'totals.net' | t }}</dt>
            <dd><bdi dir="ltr" class="mk-num">{{ net() | mkMoney: currency() }}</bdi></dd>
          </div>
        }
        @for (tax of addedTaxes(); track tax.code) {
          <div class="line">
            <dt>
              {{ tax.label }}
              @if (tax.rate !== null && tax.rate !== undefined) {
                <bdi dir="ltr" class="rate">{{ tax.rate | mkNumber: { maximumFractionDigits: 2 } }}%</bdi>
              }
            </dt>
            <dd><bdi dir="ltr" class="mk-num">{{ tax.amount | mkMoney: currency() }}</bdi></dd>
          </div>
        }
        @for (extra of extras(); track extra.labelKey) {
          <div class="line">
            <dt>{{ extra.labelKey | t }}</dt>
            <dd><bdi dir="ltr" class="mk-num">{{ extra.amount | mkMoney: currency() }}</bdi></dd>
          </div>
        }
      </dl>
      <div mkStub class="stub">
        <div class="grand">
          <span class="grand-label">{{ 'totals.total' | t }}</span>
          <bdi dir="ltr" class="grand-value mk-num">{{ total() | mkMoney: currency() }}</bdi>
        </div>
        @for (tax of withheld(); track tax.code) {
          <div class="line">
            <span>{{ 'totals.withheld' | t: { tax: tax.label } }}</span>
            <bdi dir="ltr" class="mk-num">{{ -tax.amount | mkMoney: currency() }}</bdi>
          </div>
        }
        @if (withheld().length) {
          <div class="line payable">
            <span>{{ 'totals.payable' | t }}</span>
            <bdi dir="ltr" class="mk-num">{{ payable() | mkMoney: currency() }}</bdi>
          </div>
        }
        @if (baseTotal(); as base) {
          <div class="line base">
            <span>{{ 'totals.inBase' | t: { rate: (exchangeRate() | mkRate) } }}</span>
            <bdi dir="ltr" class="mk-num">{{ base | mkMoney: baseCurrency()! }}</bdi>
          </div>
        }
      </div>
    </mk-ticket-card>
  `,
  styles: `
    :host { display: block; }
    .lines { display: grid; gap: 8px; margin: 0; }
    .line { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; font: var(--mk-body-m); }
    dt { opacity: 0.85; }
    dd { margin: 0; }
    .rate { margin-inline-start: 4px; opacity: 0.8; font: var(--mk-body-s); }
    .stub { display: grid; gap: 6px; }
    .grand { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
    .grand-label { font: var(--mk-title-s); }
    .grand-value { font: var(--mk-headline-s); }
    .payable { font: var(--mk-title-s); }
    .base { opacity: 0.85; font: var(--mk-body-s); }
  `,
})
export class DocumentTotals {
  readonly currency = input.required<string>();
  /** The company's base currency: with another `currency`, the base equivalent shows. */
  readonly baseCurrency = input<string | null>(null);
  readonly exchangeRate = input<number | null>(null);
  /** Before discounts. */
  readonly subtotal = input.required<number>();
  /** All discounts, as a positive amount. */
  readonly discount = input(0);
  readonly taxes = input<readonly TaxTotal[]>([]);
  readonly extras = input<readonly ExtraTotal[]>([]);
  readonly total = input.required<number>();
  /** The pine hero ticket (default); false for a plain card. */
  readonly hero = input(true, { transform: booleanAttribute });

  protected readonly decimals = computed(() => currencyDecimals(this.currency()));
  protected readonly net = computed(() => roundTo(this.subtotal() - this.discount(), this.decimals()));
  protected readonly addedTaxes = computed(() => this.taxes().filter((t) => !t.withholding));
  protected readonly withheld = computed(() => this.taxes().filter((t) => t.withholding && t.amount));
  protected readonly payable = computed(() => roundTo(this.total() - this.withheld().reduce((sum, t) => sum + t.amount, 0), this.decimals()));
  /** The total in the base currency, when the document is in another one and has a rate. */
  protected readonly baseTotal = computed(() => {
    const base = this.baseCurrency();
    const rate = this.exchangeRate();
    if (!base || base === this.currency() || !rate) return null;
    return roundTo(this.total() * rate, currencyDecimals(base));
  });
}
