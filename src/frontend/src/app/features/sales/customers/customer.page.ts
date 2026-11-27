import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormBuilder, FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { PartnerLookupItem } from '../../../core/api/api-partners.types';
import { SalesApi } from '../../../core/api/api-sales';
import type { CustomerCreditControl, CustomerCreditDto, CustomerProfileDto, OpenInvoiceDto } from '../../../core/api/api-sales.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, DatePipe, MoneyPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SessionService } from '../../../core/session/session.service';
import { Lookups } from '../../../shared/lookups/lookups';
import { CurrencyPicker } from '../../../shared/pickers/money-pickers';
import { SalesRepPicker } from '../../../shared/pickers/pickers';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormLayout, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import type { SelectOption } from '../../../shared/ui/options';
import { Page } from '../../../shared/ui/page';
import { MkRadioGroup, type RadioOption } from '../../../shared/ui/radio';
import { SaveBar } from '../../../shared/ui/save-bar';
import { MkSelect } from '../../../shared/ui/select';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate } from '../../../shared/ui/state-switcher';
import { SalesCreditPanel } from '../documents/doc-panels';
import { SALES_LINKS, SALES_MODULE } from '../sales.access';
import { masterForm, type MasterForm } from '../shared/master-form';
import { SalesNames } from '../shared/sales-names';

const CONTROLS: CustomerCreditControl[] = ['Inherit', 'Block', 'Approval', 'None'];

/**
 * A customer's sales profile (`/sales/customers/:partnerId`, ADR 0014 §1, §6): their rep (whose own customers they are), their price list,
 * the credit limit by amount (in a currency, or the base) and by days overdue, and what an excess does — the company's setting, block,
 * send for approval, or no control. Beside it, the credit position now (balance, released orders not invoiced, overdue) and the invoices
 * still open. The master record, the statement (also by email) and the aging stay the partners'.
 */
@Component({
  selector: 'mk-sales-customer-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    MoneyPipe,
    AmountPipe,
    DatePipe,
    Page,
    FormLayout,
    FormSection,
    Field,
    EnterNext,
    MkInput,
    MkNumberInput,
    MkSelect,
    MkRadioGroup,
    MkButton,
    Badge,
    Icon,
    SalesRepPicker,
    CurrencyPicker,
    SalesCreditPanel,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()" [subtitle]="partner()?.code ?? null" width="wide">
      @if (canPartner()) {
        <a mkActions mkButton="outlined" [routerLink]="[links.partner, partnerId()]"><mk-icon name="contact" />{{ 'sales.customer.record' | t }}</a>
      }
      @if (canStatement()) {
        <a mkActions mkButton="outlined" [routerLink]="[links.partner, partnerId(), 'statement']"><mk-icon name="envelope" />{{ 'sales.customer.statement' | t }}</a>
      }
      <mk-state-switcher [state]="record.state()" [errorMessage]="record.loadError()" (retry)="reload()">
        <ng-template mkState="loading">
          <div class="skeleton"><mk-skeleton height="220px" radius="18px" /><mk-skeleton height="180px" radius="18px" /></div>
        </ng-template>
        <ng-template mkState="content">
          <div class="two">
            <form class="stack" [formGroup]="form" (ngSubmit)="record.save()" mkEnterNext novalidate>
              <mk-form-layout>
                @if (record.conflict()) {
                  <div class="banner" role="alert">
                    <mk-icon name="exclamation-triangle" [size]="18" /><span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
                    <button type="button" mkButton="text" size="sm" (click)="reload()">{{ 'common.reload' | t }}</button>
                  </div>
                }
                <mk-form-section [title]="'sales.customer.selling' | t">
                  <mk-field for="salesRepId" [label]="'sales.doc.rep' | t" [hint]="'sales.customer.repHint' | t">
                    <mk-sales-rep-picker inputId="salesRepId" formControlName="salesRepId" [readonly]="!canEdit()" clearable />
                  </mk-field>
                  <mk-field for="priceListId" [label]="'sales.doc.priceList' | t" [hint]="'sales.customer.priceListHint' | t">
                    <mk-select inputId="priceListId" formControlName="priceListId" [options]="priceLists()" clearable />
                  </mk-field>
                </mk-form-section>
                <mk-form-section [title]="'sales.customer.credit' | t" [description]="'sales.customer.creditHint' | t">
                  <mk-field for="creditLimit" [label]="'sales.customer.limit' | t" [control]="form.controls.creditLimit" [hint]="'sales.customer.limitHint' | t">
                    <mk-number-input inputId="creditLimit" formControlName="creditLimit" [min]="0" [fractionDigits]="2" [readonly]="!canEdit()" />
                  </mk-field>
                  <mk-field for="creditLimitCurrency" [label]="'sales.customer.limitCurrency' | t">
                    <mk-currency-picker inputId="creditLimitCurrency" formControlName="creditLimitCurrency" [readonly]="!canEdit()" [placeholder]="'sales.customer.baseCurrency' | t" />
                  </mk-field>
                  <mk-field for="maxOverdueDays" [label]="'sales.customer.maxDays' | t" [control]="form.controls.maxOverdueDays" [hint]="'sales.customer.maxDaysHint' | t">
                    <mk-number-input inputId="maxOverdueDays" formControlName="maxOverdueDays" [min]="0" [readonly]="!canEdit()" />
                  </mk-field>
                  <mk-field class="wide" for="creditControl" [label]="'sales.customer.control' | t">
                    <mk-radio-group inputId="creditControl" formControlName="creditControl" appearance="segmented" [options]="controls()" [ariaLabel]="'sales.customer.control' | t" />
                  </mk-field>
                  <p class="hint wide">{{ 'sales.customer.controls.' + form.controls.creditControl.value + 'Hint' | t }}</p>
                  <mk-field for="notes" class="wide" [label]="'sales.doc.notes' | t" [control]="form.controls.notes">
                    <textarea mkInput autosize id="notes" formControlName="notes" rows="2" [readonly]="!canEdit()" dir="auto"></textarea>
                  </mk-field>
                </mk-form-section>
              </mk-form-layout>
            </form>

            <div class="stack">
              @if (credit(); as c) {
                <mk-sales-credit-panel [credit]="c" />
                <dl class="facts panel mk-panel">
                  <div><dt>{{ 'sales.customer.overdueAmount' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ c.exposure.overdueBase | mkMoney: c.exposure.baseCurrency }}</bdi></dd></div>
                  <div><dt>{{ 'sales.customer.overdueItems' | t }}</dt><dd><bdi dir="ltr">{{ c.exposure.overdueCount }}</bdi></dd></div>
                  @if (c.exposure.oldestOverdueDueDate) {
                    <div><dt>{{ 'sales.customer.oldestDue' | t }}</dt><dd><bdi>{{ c.exposure.oldestOverdueDueDate | mkDate }}</bdi></dd></div>
                  }
                  <div><dt>{{ 'sales.customer.unapplied' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ c.exposure.unappliedCreditBase | mkMoney: c.exposure.baseCurrency }}</bdi></dd></div>
                </dl>
              } @else if (creditError()) {
                <p class="empty">{{ creditError() }}</p>
              }
              <section class="panel mk-panel" [attr.aria-label]="'sales.customer.openInvoices' | t">
                <h2>{{ 'sales.customer.openInvoices' | t }}</h2>
                @if (invoices(); as list) {
                  @if (list.length) {
                    <div class="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th scope="col">{{ 'sales.invoices.number' | t }}</th>
                            <th scope="col">{{ 'sales.doc.dueDate' | t }}</th>
                            <th scope="col" class="num">{{ 'sales.invoices.remaining' | t }}</th>
                          </tr>
                        </thead>
                        <tbody>
                          @for (i of list; track i.invoiceId) {
                            <tr>
                              <td><a [routerLink]="['/sales/invoices', i.invoiceId]"><bdi dir="ltr">{{ i.number }}</bdi></a></td>
                              <td>
                                <bdi>{{ i.dueDate ?? i.date | mkDate }}</bdi>
                                @if (i.overdue) {
                                  <mk-badge tone="danger">{{ 'sales.customer.overdue' | t }}</mk-badge>
                                }
                              </td>
                              <td class="num"><bdi dir="ltr" class="mk-num">{{ i.remaining | mkAmount: i.currencyCode }}</bdi> <small>{{ i.currencyCode }}</small></td>
                            </tr>
                          }
                        </tbody>
                      </table>
                    </div>
                  } @else {
                    <p class="empty">{{ 'sales.customer.noOpenInvoices' | t }}</p>
                  }
                }
              </section>
              <div class="links">
                @if (can('sa.quotations.create')) {
                  <a mkButton="tonal" routerLink="/sales/quotations/new" [queryParams]="{ customer: partnerId() }"><mk-icon name="file-text" />{{ 'sales.quotations.new' | t }}</a>
                }
                @if (can('sa.orders.create')) {
                  <a mkButton="tonal" routerLink="/sales/orders/new" [queryParams]="{ customer: partnerId() }"><mk-icon name="clipboard-list" />{{ 'sales.orders.new' | t }}</a>
                }
                @if (can('sa.invoices.create')) {
                  <a mkButton="tonal" routerLink="/sales/invoices/new" [queryParams]="{ customer: partnerId(), direct: 1 }"><mk-icon name="shop" />{{ 'sales.invoices.newDirect' | t }}</a>
                }
              </div>
            </div>
          </div>

          <mk-save-bar
            [visible]="canEdit() && (record.dirty() > 0 || record.status() !== 'idle')"
            [dirty]="record.dirty()"
            [status]="record.status()"
            [error]="record.saveError()"
            [failures]="record.failures()"
            (save)="record.save()"
            (discard)="record.discard()"
          />
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styleUrl: '../pricing/pricing.scss',
  styles: `small { font: var(--mk-body-s); color: var(--mk-on-surface-variant); } td mk-badge { margin-inline-start: 6px; }`,
})
export class CustomerPage {
  private readonly api = inject(SalesApi);
  private readonly lookups = inject(Lookups);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly names = inject(SalesNames);
  private readonly i18n = inject(I18n);

  readonly partnerId = input.required<string>();

  protected readonly links = SALES_LINKS;
  protected readonly partner = signal<PartnerLookupItem | null>(null);
  protected readonly credit = signal<CustomerCreditDto | null>(null);
  protected readonly creditError = signal<string | null>(null);
  protected readonly invoices = signal<OpenInvoiceDto[] | null>(null);
  protected readonly canEdit = computed(() => this.session.can('sa.setup.edit', SALES_MODULE));
  protected readonly canPartner = computed(() => this.session.can(SALES_LINKS.partnersView));
  protected readonly canStatement = computed(() => this.session.can(SALES_LINKS.partnersReports));

  protected readonly form = inject(FormBuilder).nonNullable.group({
    salesRepId: new FormControl<string | null>(null),
    priceListId: new FormControl<string | null>(null),
    creditLimit: new FormControl<number | null>(null, Validators.min(0)),
    creditLimitCurrency: new FormControl<string | null>(null),
    maxOverdueDays: new FormControl<number | null>(null, Validators.min(0)),
    creditControl: ['Inherit' as CustomerCreditControl],
    notes: ['', Validators.maxLength(500)],
  });

  protected readonly controls = computed<RadioOption<CustomerCreditControl>[]>(() => {
    this.i18n.locale();
    return CONTROLS.map((c) => ({ value: c, label: this.i18n.t(`sales.customer.controls.${c}`) }));
  });
  protected readonly priceLists = computed<SelectOption<string>[]>(() => {
    this.i18n.locale();
    return this.names.priceLists().map((l) => ({ value: l.id, label: `${l.code} · ${this.i18n.name(l)}`, hint: l.currencyCode, icon: 'tags' }));
  });
  protected readonly title = computed(() => (this.partner() ? this.i18n.name(this.partner()) : this.i18n.t('sales.customer.title')));

  protected readonly record: MasterForm<CustomerProfileDto> = masterForm<CustomerProfileDto>(this.form, {
    load: () => this.api.customerProfile(this.partnerId()),
    apply: (p) => this.apply(p),
    save: () => {
      const v = this.form.getRawValue();
      return this.api.saveCustomerProfile(this.partnerId(), { ...v, notes: v.notes.trim() || null, rowVersion: this.record.value()?.rowVersion ?? null });
    },
  });

  constructor() {
    void this.names.loadPriceLists();
    effect(() => {
      const id = this.partnerId();
      untracked(() => {
        void this.record.load(false);
        void this.lookups.partner(id).then((p) => this.partner.set(p)).catch(() => undefined);
        void this.loadPosition(id);
      });
    });
  }

  protected can(permission: string): boolean {
    return this.session.can(permission, SALES_MODULE);
  }

  protected reload(): void {
    void this.record.load(false);
    void this.loadPosition(this.partnerId());
  }

  private apply(p: CustomerProfileDto | null): void {
    this.form.reset({
      salesRepId: p?.salesRepId ?? null,
      priceListId: p?.priceListId ?? null,
      creditLimit: p?.creditLimit ?? null,
      creditLimitCurrency: p?.creditLimitCurrency ?? null,
      maxOverdueDays: p?.maxOverdueDays ?? null,
      creditControl: p?.creditControl ?? 'Inherit',
      notes: p?.notes ?? '',
    });
    if (this.canEdit()) this.form.enable();
    else this.form.disable();
    // A saved profile changes the credit position (the limit, the control).
    if (p?.rowVersion) void this.loadPosition(this.partnerId());
  }

  private async loadPosition(id: string): Promise<void> {
    const companyId = this.branches.company()?.id;
    if (companyId && this.session.can('sa.orders.view', SALES_MODULE)) {
      try {
        this.credit.set(await this.api.customerCredit(id, companyId, 0));
        this.creditError.set(null);
      } catch {
        this.credit.set(null);
      }
    }
    if (this.session.can('sa.collections.view', SALES_MODULE)) {
      this.invoices.set(await this.api.openInvoices(id).catch(() => []));
    }
  }

  hasUnsavedChanges(): boolean {
    return this.canEdit() && this.record.hasUnsavedChanges();
  }

}
