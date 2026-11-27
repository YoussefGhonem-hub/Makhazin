import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormBuilder, FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { SalesApi } from '../../../core/api/api-sales';
import type { ResolvedPrice } from '../../../core/api/api-sales.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { AmountPipe, NumberPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { I18n } from '../../../core/i18n/i18n.service';
import { BranchContext } from '../../../core/session/branch-context.service';
import { ItemPicker, UnitPicker } from '../../../shared/pickers/item-picker';
import { CurrencyPicker } from '../../../shared/pickers/money-pickers';
import { PartnerPicker } from '../../../shared/pickers/pickers';
import { Badge } from '../../../shared/ui/chips';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkNumberInput } from '../../../shared/ui/number-input';
import type { SelectOption } from '../../../shared/ui/options';
import { Page } from '../../../shared/ui/page';
import { MkSelect } from '../../../shared/ui/select';
import { Skeleton } from '../../../shared/ui/skeleton';
import { SalesNames } from '../shared/sales-names';
import { priceSourceKey, todayIso } from '../shared/sales-rules';

/**
 * "Which price applies?" (ADR 0014 §3–§4): an item, a quantity and unit, a customer (their price list and discount rules), a currency and a
 * date — the server's resolver answers what a sales line would get: the list price and where it came from, the minimum price, the rule
 * discounts that apply and the net unit price, and the free goods of a quantity deal.
 */
@Component({
  selector: 'mk-sales-price-check-page',
  imports: [ReactiveFormsModule, TranslatePipe, AmountPipe, NumberPipe, QuantityPipe, Page, ItemPicker, UnitPicker, PartnerPicker, CurrencyPicker, MkSelect, MkNumberInput, MkDatePicker, Field, Badge, Icon, EmptyState, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'sales.priceCheck.title' | t" [subtitle]="'sales.priceCheck.subtitle' | t">
      <div class="two">
        <form class="panel mk-panel" [formGroup]="form" novalidate>
          <h2>{{ 'sales.priceCheck.question' | t }}</h2>
          <mk-field for="pc-item" [label]="'lines.item' | t" [control]="form.controls.itemId" required>
            <mk-item-picker inputId="pc-item" formControlName="itemId" purpose="sale" scanButton />
          </mk-field>
          <div class="toolbar">
            <mk-field for="pc-qty" [label]="'lines.quantity' | t">
              <mk-number-input inputId="pc-qty" formControlName="quantity" [min]="0" [fractionDigits]="6" />
            </mk-field>
            <mk-field for="pc-unit" [label]="'lines.unit' | t">
              <mk-unit-picker inputId="pc-unit" formControlName="unitId" [itemId]="form.controls.itemId.value" />
            </mk-field>
          </div>
          <mk-field for="pc-customer" [label]="'sales.doc.customer' | t" [hint]="'sales.priceCheck.customerHint' | t">
            <mk-partner-picker inputId="pc-customer" formControlName="customerId" role="Customer" clearable />
          </mk-field>
          @if (priceLists().length) {
            <mk-field for="pc-list" [label]="'sales.doc.priceList' | t">
              <mk-select inputId="pc-list" formControlName="priceListId" [options]="priceLists()" clearable [placeholder]="'sales.priceCheck.customersList' | t" />
            </mk-field>
          }
          <div class="toolbar">
            <mk-field for="pc-currency" [label]="'sales.doc.currency' | t">
              <mk-currency-picker inputId="pc-currency" formControlName="currency" />
            </mk-field>
            <mk-field for="pc-date" [label]="'sales.doc.date' | t">
              <mk-date-picker inputId="pc-date" formControlName="date" [clearable]="false" />
            </mk-field>
          </div>
        </form>

        <section class="panel mk-panel" aria-live="polite" [attr.aria-label]="'sales.priceCheck.answer' | t">
          <h2>{{ 'sales.priceCheck.answer' | t }}</h2>
          @if (!form.controls.itemId.value) {
            <mk-empty-state [title]="'sales.priceCheck.pickTitle' | t" [message]="'sales.priceCheck.pick' | t" [compact]="true" />
          } @else if (loading() && !result()) {
            <mk-skeleton height="180px" radius="14px" />
          } @else if (error()) {
            <p class="empty" role="alert">{{ error() }}</p>
          } @else if (result(); as r) {
            <dl class="facts">
              <div class="hero">
                <dt>{{ 'sales.priceCheck.net' | t }}</dt>
                <dd>
                  @if (r.netUnitPrice !== null) {
                    <bdi dir="ltr" class="mk-num">{{ r.netUnitPrice | mkAmount: r.currencyCode }}</bdi> <small>{{ r.currencyCode }}</small>
                  } @else {
                    {{ 'sales.priceCheck.noPrice' | t }}
                  }
                </dd>
              </div>
              <div>
                <dt>{{ 'sales.priceCheck.list' | t }}</dt>
                <dd>
                  @if (r.listPrice !== null) {
                    <bdi dir="ltr" class="mk-num">{{ r.listPrice | mkAmount: r.currencyCode }}</bdi>
                  } @else {
                    —
                  }
                </dd>
              </div>
              <div><dt>{{ 'sales.priceCheck.source' | t }}</dt><dd>{{ sourceKey(r.source) | t }}</dd></div>
              @if (r.priceListId) {
                <div><dt>{{ 'sales.doc.priceList' | t }}</dt><dd>{{ names.priceList(r.priceListId) || '—' }}</dd></div>
              }
              <div>
                <dt>{{ 'sales.priceLists.minimumPrice' | t }}</dt>
                <dd>
                  @if (r.minimumPrice !== null) {
                    <bdi dir="ltr" class="mk-num">{{ r.minimumPrice | mkAmount: r.currencyCode }}</bdi>
                  } @else {
                    —
                  }
                </dd>
              </div>
              <div><dt>{{ 'sales.priceCheck.taxIncluded' | t }}</dt><dd>{{ (r.pricesIncludeTax ? 'common.yes' : 'common.no') | t }}</dd></div>
            </dl>
            <div class="deals">
              @if (r.ruleDiscountPercent > 0) {
                <mk-badge tone="info"><mk-icon name="badge-percent" [size]="14" />{{ 'sales.priceCheck.rulePercent' | t }} <bdi dir="ltr">{{ r.ruleDiscountPercent | mkNumber: { maximumFractionDigits: 2 } }}%</bdi></mk-badge>
              }
              @if (r.ruleDiscountAmount > 0) {
                <mk-badge tone="info"><mk-icon name="badge-percent" [size]="14" />{{ 'sales.priceCheck.ruleAmount' | t }} <bdi dir="ltr">{{ r.ruleDiscountAmount | mkAmount: r.currencyCode }}</bdi></mk-badge>
              }
              @if (r.freeBaseQuantity > 0) {
                <mk-badge tone="success"><mk-icon name="gift" [size]="14" />{{ 'sales.priceCheck.free' | t: { quantity: (r.freeBaseQuantity | mkQty) } }} {{ r.freeItemId ? names.itemName(r.freeItemId) : '' }}</mk-badge>
              }
              @if (r.discountRuleIds.length) {
                <span class="hint">{{ 'sales.priceCheck.rules' | t: { count: r.discountRuleIds.length } }}</span>
              } @else {
                <span class="hint">{{ 'sales.priceCheck.noRules' | t }}</span>
              }
            </div>
          }
        </section>
      </div>
    </mk-page>
  `,
  styleUrl: './pricing.scss',
  styles: `.deals { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; } small { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }`,
})
export class PriceCheckPage {
  private readonly api = inject(SalesApi);
  private readonly branches = inject(BranchContext);
  protected readonly names = inject(SalesNames);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    itemId: new FormControl<string | null>(null, Validators.required),
    quantity: new FormControl<number | null>(1),
    unitId: new FormControl<string | null>(null),
    customerId: new FormControl<string | null>(null),
    priceListId: new FormControl<string | null>(null),
    currency: new FormControl<string | null>(null),
    date: [todayIso()],
  });
  protected readonly result = signal<ResolvedPrice | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sequence = 0;
  protected readonly priceLists = computed<SelectOption<string>[]>(() => {
    this.i18n.locale();
    return this.names.priceLists().map((l) => ({ value: l.id, label: `${l.code} · ${this.i18n.name(l)}`, hint: l.currencyCode, icon: 'tags' }));
  });

  constructor() {
    void this.names.loadPriceLists();
    effect(() => {
      const company = this.branches.company();
      untracked(() => {
        if (company && !this.form.controls.currency.value) this.form.controls.currency.setValue(company.baseCurrency, { emitEvent: false });
      });
    });
    this.form.valueChanges.subscribe(() => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.ask(), 300);
    });
  }

  protected sourceKey(source: ResolvedPrice['source']): string {
    return priceSourceKey(source);
  }

  private async ask(): Promise<void> {
    const v = this.form.getRawValue();
    const companyId = this.branches.company()?.id;
    if (!v.itemId || !companyId) {
      this.result.set(null);
      return;
    }
    const id = ++this.sequence;
    this.loading.set(true);
    this.error.set(null);
    try {
      const answer = await this.api.resolvePrice({ companyId, itemId: v.itemId, date: v.date, quantity: v.quantity ?? 1, unitId: v.unitId, currency: v.currency, customerId: v.customerId, priceListId: v.priceListId });
      if (id !== this.sequence) return;
      this.result.set(answer);
      if (answer.freeItemId) void this.names.loadItems([answer.freeItemId]);
    } catch (failure) {
      if (id === this.sequence) this.error.set(this.errors.describe(failure));
    } finally {
      if (id === this.sequence) this.loading.set(false);
    }
  }
}
