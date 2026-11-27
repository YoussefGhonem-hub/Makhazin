import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormBuilder, FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { SalesApi } from '../../../core/api/api-sales';
import type { CustomerGroupDto, DiscountKind, DiscountRuleDto, ItemGroupDto, SaveDiscountRuleRequest } from '../../../core/api/api-sales.types';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SessionService } from '../../../core/session/session.service';
import { CustomFields } from '../../../shared/document/custom-fields';
import { ItemPicker } from '../../../shared/pickers/item-picker';
import { CurrencyPicker } from '../../../shared/pickers/money-pickers';
import { PartnerPicker } from '../../../shared/pickers/pickers';
import { MkButton } from '../../../shared/ui/button';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDatePicker } from '../../../shared/ui/date-picker';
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
import { MkSwitch } from '../../../shared/ui/switch';
import { SALES_MODULE } from '../sales.access';
import { masterForm, type MasterForm } from '../shared/master-form';

type ProductScope = 'all' | 'group' | 'item';
type CustomerScope = 'all' | 'group' | 'customer';

/**
 * A discount rule (`/sales/discounts/new`, `/:id`, ADR 0014 §4): a percent, an amount per base unit (in a currency), or free goods — buy X
 * get Y of the same item or another; for an item, an item group or everything, and a customer, a customer group or everyone; from a
 * minimum quantity, between two dates. Rules apply by priority (lower first), then the narrowest; a rule that does not stack applies alone,
 * stacking ones compound (percents) and add (amounts). Lines show the rule they got.
 */
@Component({
  selector: 'mk-sales-discount-rule-page',
  imports: [
    ReactiveFormsModule,
    TranslatePipe,
    Page,
    FormLayout,
    FormSection,
    Field,
    EnterNext,
    MkInput,
    MkNumberInput,
    MkSelect,
    MkSwitch,
    MkRadioGroup,
    MkDatePicker,
    MkButton,
    Icon,
    ItemPicker,
    PartnerPicker,
    CurrencyPicker,
    CustomFields,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()" [subtitle]="record.value()?.code ?? null">
      @if (record.value() && canEdit()) {
        <button mkActions type="button" mkButton="danger-text" (click)="remove()"><mk-icon name="trash" />{{ 'common.delete' | t }}</button>
      }
      <mk-state-switcher [state]="record.state()" [errorMessage]="record.loadError()" (retry)="reload()">
        <ng-template mkState="loading">
          <div class="skeleton"><mk-skeleton height="200px" radius="18px" /><mk-skeleton height="240px" radius="18px" /></div>
        </ng-template>
        <ng-template mkState="content">
          <form class="stack" [formGroup]="form" (ngSubmit)="record.save()" mkEnterNext novalidate>
            <mk-form-layout>
              @if (record.conflict()) {
                <div class="banner" role="alert">
                  <mk-icon name="exclamation-triangle" [size]="18" /><span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
                  <button type="button" mkButton="text" size="sm" (click)="reload()">{{ 'common.reload' | t }}</button>
                </div>
              }
              <mk-form-section [title]="'sales.discounts.identity' | t">
                <mk-field for="code" [label]="'sales.masters.code' | t" [control]="form.controls.code" required>
                  <input mkInput id="code" formControlName="code" dir="ltr" autocapitalize="characters" />
                </mk-field>
                <mk-field for="isActive" [label]="'common.status' | t">
                  <mk-switch inputId="isActive" formControlName="isActive" [label]="(form.controls.isActive.value ? 'common.active' : 'common.inactive') | t" />
                </mk-field>
                <mk-field for="nameAr" [label]="'sales.masters.nameAr' | t" [control]="form.controls.nameAr" required>
                  <input mkInput id="nameAr" formControlName="nameAr" dir="rtl" lang="ar" />
                </mk-field>
                <mk-field for="nameEn" [label]="'sales.masters.nameEn' | t" [control]="form.controls.nameEn">
                  <input mkInput id="nameEn" formControlName="nameEn" dir="ltr" lang="en" />
                </mk-field>
              </mk-form-section>

              <mk-form-section [title]="'sales.discounts.what' | t">
                <mk-field class="wide" for="kind" [label]="'sales.discounts.kind' | t">
                  <mk-radio-group inputId="kind" formControlName="kind" appearance="segmented" [options]="kinds()" [ariaLabel]="'sales.discounts.kind' | t" />
                </mk-field>
                @switch (value().kind) {
                  @case ('Percent') {
                    <mk-field for="value" [label]="'sales.discounts.percent' | t" [control]="form.controls.value" required>
                      <mk-number-input inputId="value" formControlName="value" [min]="0" [max]="100" [fractionDigits]="2" suffix="%" />
                    </mk-field>
                  }
                  @case ('Amount') {
                    <mk-field for="value" [label]="'sales.discounts.amount' | t" [control]="form.controls.value" [hint]="'sales.discounts.amountHint' | t" required>
                      <mk-number-input inputId="value" formControlName="value" [min]="0" [fractionDigits]="4" />
                    </mk-field>
                    <mk-field for="currencyCode" [label]="'sales.doc.currency' | t" [control]="form.controls.currencyCode" required>
                      <mk-currency-picker inputId="currencyCode" formControlName="currencyCode" />
                    </mk-field>
                  }
                  @case ('FreeGoods') {
                    <mk-field for="buyQuantity" [label]="'sales.discounts.buy' | t" [control]="form.controls.buyQuantity" required>
                      <mk-number-input inputId="buyQuantity" formControlName="buyQuantity" [min]="0" [fractionDigits]="6" />
                    </mk-field>
                    <mk-field for="freeQuantity" [label]="'sales.discounts.get' | t" [control]="form.controls.freeQuantity" required>
                      <mk-number-input inputId="freeQuantity" formControlName="freeQuantity" [min]="0" [fractionDigits]="6" />
                    </mk-field>
                    <mk-field class="wide" for="freeItemId" [label]="'sales.discounts.freeItem' | t" [hint]="'sales.discounts.freeItemHint' | t">
                      <mk-item-picker inputId="freeItemId" formControlName="freeItemId" purpose="sale" clearable />
                    </mk-field>
                    <p class="hint wide">{{ 'sales.discounts.dealExample' | t: { buy: value().buyQuantity ?? 0, get: value().freeQuantity ?? 0 } }}</p>
                  }
                }
              </mk-form-section>

              <mk-form-section [title]="'sales.discounts.who' | t">
                <mk-field class="wide" for="productScope" [label]="'sales.discounts.products' | t">
                  <mk-radio-group inputId="productScope" formControlName="productScope" appearance="segmented" [options]="productScopes()" [ariaLabel]="'sales.discounts.products' | t" />
                </mk-field>
                @if (value().productScope === 'item') {
                  <mk-field for="itemId" [label]="'lines.item' | t" [control]="form.controls.itemId" required>
                    <mk-item-picker inputId="itemId" formControlName="itemId" purpose="sale" />
                  </mk-field>
                } @else if (value().productScope === 'group') {
                  <mk-field for="itemGroupId" [label]="'sales.discounts.itemGroup' | t" [control]="form.controls.itemGroupId" required>
                    <mk-select inputId="itemGroupId" formControlName="itemGroupId" [options]="itemGroups()" filter />
                  </mk-field>
                }
                <mk-field class="wide" for="customerScope" [label]="'sales.discounts.customers' | t">
                  <mk-radio-group inputId="customerScope" formControlName="customerScope" appearance="segmented" [options]="customerScopes()" [ariaLabel]="'sales.discounts.customers' | t" />
                </mk-field>
                @if (value().customerScope === 'customer') {
                  <mk-field for="customerId" [label]="'sales.doc.customer' | t" [control]="form.controls.customerId" required>
                    <mk-partner-picker inputId="customerId" formControlName="customerId" role="Customer" />
                  </mk-field>
                } @else if (value().customerScope === 'group') {
                  <mk-field for="partnerGroupId" [label]="'sales.discounts.customerGroup' | t" [control]="form.controls.partnerGroupId" required>
                    <mk-select inputId="partnerGroupId" formControlName="partnerGroupId" [options]="customerGroups()" filter />
                  </mk-field>
                }
              </mk-form-section>

              <mk-form-section [title]="'sales.discounts.when' | t" [description]="'sales.discounts.whenHint' | t">
                <mk-field for="minQuantity" [label]="'sales.discounts.minQuantity' | t" [control]="form.controls.minQuantity">
                  <mk-number-input inputId="minQuantity" formControlName="minQuantity" [min]="0" [fractionDigits]="6" />
                </mk-field>
                <mk-field for="priority" [label]="'sales.discounts.priority' | t" [control]="form.controls.priority" [hint]="'sales.discounts.priorityHint' | t">
                  <mk-number-input inputId="priority" formControlName="priority" [min]="0" />
                </mk-field>
                <mk-field for="validFrom" [label]="'sales.masters.validFrom' | t">
                  <mk-date-picker inputId="validFrom" formControlName="validFrom" />
                </mk-field>
                <mk-field for="validTo" [label]="'sales.masters.validTo' | t">
                  <mk-date-picker inputId="validTo" formControlName="validTo" [min]="value().validFrom" />
                </mk-field>
                <mk-field for="companyId" [label]="'sales.priceLists.company' | t">
                  <mk-select inputId="companyId" formControlName="companyId" [options]="companies()" [placeholder]="'sales.priceLists.allCompanies' | t" clearable />
                </mk-field>
                <div class="switches">
                  <mk-switch formControlName="stackable" [label]="'sales.discounts.stackable' | t" />
                </div>
                <mk-field for="notes" class="wide" [label]="'sales.doc.notes' | t">
                  <textarea mkInput autosize id="notes" formControlName="notes" rows="2" dir="auto"></textarea>
                </mk-field>
              </mk-form-section>
            </mk-form-layout>
          </form>
          <mk-custom-fields entityType="sa.discountRule" [entityId]="record.value()?.id ?? null" [readonly]="!canEdit()" />

          <mk-save-bar
            [visible]="canEdit() && (isNew() || record.dirty() > 0 || record.status() !== 'idle')"
            [dirty]="record.dirty()"
            [status]="record.status()"
            [error]="record.saveError()"
            [failures]="record.failures()"
            [label]="isNew() ? ('sales.discounts.new' | t) : null"
            [saveLabel]="isNew() ? ('common.create' | t) : null"
            (save)="record.save()"
            (discard)="record.discard()"
          />
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styleUrl: '../pricing/pricing.scss',
})
export class DiscountRulePage {
  private readonly api = inject(SalesApi);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly router = inject(Router);

  readonly id = input<string | null>(null);

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly canEdit = computed(() => this.session.can(this.isNew() ? 'sa.discounts.create' : 'sa.discounts.edit', SALES_MODULE));
  private readonly groups = signal<ItemGroupDto[]>([]);
  private readonly partnerGroups = signal<CustomerGroupDto[]>([]);
  private readonly tick = signal(0);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    code: ['', [Validators.required, Validators.maxLength(30)]],
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', Validators.maxLength(200)],
    kind: ['Percent' as DiscountKind],
    value: new FormControl<number | null>(null, Validators.min(0)),
    currencyCode: new FormControl<string | null>(null),
    buyQuantity: new FormControl<number | null>(null, Validators.min(0)),
    freeQuantity: new FormControl<number | null>(null, Validators.min(0)),
    freeItemId: new FormControl<string | null>(null),
    productScope: ['all' as ProductScope],
    itemId: new FormControl<string | null>(null),
    itemGroupId: new FormControl<string | null>(null),
    customerScope: ['all' as CustomerScope],
    customerId: new FormControl<string | null>(null),
    partnerGroupId: new FormControl<string | null>(null),
    minQuantity: new FormControl<number | null>(0, Validators.min(0)),
    priority: new FormControl<number | null>(100, Validators.min(0)),
    validFrom: new FormControl<string | null>(null),
    validTo: new FormControl<string | null>(null),
    companyId: new FormControl<string | null>(null),
    stackable: [false],
    isActive: [true],
    notes: [''],
  });

  protected readonly value = computed(() => {
    this.tick();
    return this.form.getRawValue();
  });
  protected readonly kinds = computed<RadioOption<DiscountKind>[]>(() => {
    this.i18n.locale();
    return (['Percent', 'Amount', 'FreeGoods'] as DiscountKind[]).map((k) => ({ value: k, label: this.i18n.t(`sales.discounts.kinds.${k}`), icon: k === 'FreeGoods' ? 'gift' : 'badge-percent' }));
  });
  protected readonly productScopes = computed<RadioOption<ProductScope>[]>(() => {
    this.i18n.locale();
    return (['all', 'group', 'item'] as ProductScope[]).map((s) => ({ value: s, label: this.i18n.t(`sales.discounts.productScopes.${s}`) }));
  });
  protected readonly customerScopes = computed<RadioOption<CustomerScope>[]>(() => {
    this.i18n.locale();
    return (['all', 'group', 'customer'] as CustomerScope[]).map((s) => ({ value: s, label: this.i18n.t(`sales.discounts.customerScopes.${s}`) }));
  });
  protected readonly itemGroups = computed<SelectOption<string>[]>(() => this.groups().map((g) => ({ value: g.id, label: `${g.code} · ${this.i18n.name(g)}` })));
  protected readonly customerGroups = computed<SelectOption<string>[]>(() => this.partnerGroups().map((g) => ({ value: g.id, label: `${g.code} · ${this.i18n.name(g)}` })));
  protected readonly companies = computed<SelectOption<string>[]>(() => this.branches.companies().map((c) => ({ value: c.id, label: this.i18n.name(c), icon: 'building' })));

  protected readonly record: MasterForm<DiscountRuleDto> = masterForm<DiscountRuleDto>(this.form, {
    load: () => this.api.discountRule(this.id()!),
    apply: (r) => this.apply(r),
    save: () => (this.record.value() ? this.api.updateDiscountRule(this.record.value()!.id, this.body()) : this.api.createDiscountRule(this.body())),
    created: (r) => void this.router.navigate(['/sales/discounts', r.id], { replaceUrl: true }),
  });
  protected readonly title = computed(() => (this.record.value() ? this.i18n.name(this.record.value()) : this.i18n.t('sales.discounts.new')));

  constructor() {
    void this.api.itemGroups().then((g) => this.groups.set(g)).catch(() => undefined);
    void this.api.customerGroups().then((g) => this.partnerGroups.set(g)).catch(() => undefined);
    effect(() => {
      const isNew = this.isNew();
      this.id();
      untracked(() => void this.record.load(isNew));
    });
    this.form.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
  }

  protected reload(): void {
    void this.record.load(this.isNew());
  }

  private apply(r: DiscountRuleDto | null): void {
    this.form.reset({
      code: r?.code ?? '',
      nameAr: r?.nameAr ?? '',
      nameEn: r?.nameEn ?? '',
      kind: r?.kind ?? 'Percent',
      value: r ? r.value : null,
      currencyCode: r?.currencyCode ?? this.branches.company()?.baseCurrency ?? null,
      buyQuantity: r?.buyQuantity || null,
      freeQuantity: r?.freeQuantity || null,
      freeItemId: r?.freeItemId ?? null,
      productScope: r?.itemId ? 'item' : r?.itemGroupId ? 'group' : 'all',
      itemId: r?.itemId ?? null,
      itemGroupId: r?.itemGroupId ?? null,
      customerScope: r?.customerId ? 'customer' : r?.partnerGroupId ? 'group' : 'all',
      customerId: r?.customerId ?? null,
      partnerGroupId: r?.partnerGroupId ?? null,
      minQuantity: r?.minQuantity ?? 0,
      priority: r?.priority ?? 100,
      validFrom: r?.validFrom ?? null,
      validTo: r?.validTo ?? null,
      companyId: r?.companyId ?? null,
      stackable: r?.stackable ?? false,
      isActive: r?.isActive ?? true,
      notes: r?.notes ?? '',
    });
    if (this.canEdit()) this.form.enable();
    else this.form.disable();
    this.tick.update((n) => n + 1);
  }

  private body(): SaveDiscountRuleRequest {
    const v = this.form.getRawValue();
    const free = v.kind === 'FreeGoods';
    return {
      code: v.code.trim(),
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim() || null,
      kind: v.kind,
      value: free ? 0 : (v.value ?? 0),
      currencyCode: v.kind === 'Amount' ? v.currencyCode : null,
      buyQuantity: free ? (v.buyQuantity ?? 0) : 0,
      freeQuantity: free ? (v.freeQuantity ?? 0) : 0,
      freeItemId: free ? v.freeItemId : null,
      itemId: v.productScope === 'item' ? v.itemId : null,
      itemGroupId: v.productScope === 'group' ? v.itemGroupId : null,
      customerId: v.customerScope === 'customer' ? v.customerId : null,
      partnerGroupId: v.customerScope === 'group' ? v.partnerGroupId : null,
      minQuantity: v.minQuantity ?? 0,
      priority: v.priority ?? 100,
      validFrom: v.validFrom,
      validTo: v.validTo,
      companyId: v.companyId,
      stackable: v.stackable,
      isActive: v.isActive,
      notes: v.notes.trim() || null,
      rowVersion: this.record.value()?.rowVersion ?? null,
    };
  }

  protected async remove(): Promise<void> {
    const r = this.record.value();
    if (!r) return;
    const ok = await this.confirm.ask({ titleKey: 'sales.masters.deleteTitle', messageKey: 'sales.masters.deleteText', params: { name: this.i18n.name(r) }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.deleteDiscountRule(r.id);
      this.notify.success('sales.masters.deleted', { name: this.i18n.name(r) });
      await this.router.navigateByUrl('/sales/discounts');
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  hasUnsavedChanges(): boolean {
    return this.canEdit() && this.record.hasUnsavedChanges();
  }
}
