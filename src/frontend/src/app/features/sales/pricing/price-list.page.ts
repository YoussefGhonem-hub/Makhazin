import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { SalesApi } from '../../../core/api/api-sales';
import type { PriceListDto, PriceListKind, PriceListLineInfo, SavePriceListRequest } from '../../../core/api/api-sales.types';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SessionService } from '../../../core/session/session.service';
import { CustomFields } from '../../../shared/document/custom-fields';
import { LineCell, LineEditor } from '../../../shared/lines/line-editor';
import type { LineColumn } from '../../../shared/lines/line-editor.types';
import { CurrencyPicker } from '../../../shared/pickers/money-pickers';
import { MkButton } from '../../../shared/ui/button';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormLayout, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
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
import { SalesNames } from '../shared/sales-names';

type PriceLineForm = FormGroup<{
  id: FormControl<string | null>;
  itemId: FormControl<string | null>;
  unitId: FormControl<string | null>;
  minQuantity: FormControl<number | null>;
  unitPrice: FormControl<number | null>;
  minimumPrice: FormControl<number | null>;
  validFrom: FormControl<string | null>;
  validTo: FormControl<string | null>;
}>;

function priceLine(l: Partial<PriceListLineInfo> = {}): PriceLineForm {
  return new FormGroup({
    id: new FormControl<string | null>(l.id ?? null),
    itemId: new FormControl<string | null>(l.itemId ?? null),
    unitId: new FormControl<string | null>(l.unitId ?? null),
    minQuantity: new FormControl<number | null>(l.minQuantity ?? 0, [Validators.min(0)]),
    unitPrice: new FormControl<number | null>(l.unitPrice ?? null, [Validators.min(0)]),
    minimumPrice: new FormControl<number | null>(l.minimumPrice ?? null, [Validators.min(0)]),
    validFrom: new FormControl<string | null>(l.validFrom ?? null),
    validTo: new FormControl<string | null>(l.validTo ?? null),
  });
}

const KINDS: PriceListKind[] = ['Retail', 'Wholesale', 'Distributor', 'Other'];

/**
 * A price list (`/sales/price-lists/new`, `/:id`, ADR 0014 §3): wholesale, retail, distributors or other, in one currency, valid between
 * two dates, for one company or all; the default list of its currency prices every customer without one. Each line is an item's price in
 * a unit (or the base unit × the factor), from a minimum quantity up (quantity breaks: the highest reached wins), with the item's minimum
 * price and its own validity.
 */
@Component({
  selector: 'mk-sales-price-list-page',
  imports: [
    ReactiveFormsModule,
    TranslatePipe,
    Page,
    FormLayout,
    FormSection,
    Field,
    EnterNext,
    MkInput,
    MkSelect,
    MkSwitch,
    MkRadioGroup,
    MkDatePicker,
    MkButton,
    Icon,
    CurrencyPicker,
    LineEditor,
    LineCell,
    CustomFields,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()" [subtitle]="record.value()?.code ?? null" width="wide">
      @if (record.value() && canEdit()) {
        <button mkActions type="button" mkButton="danger-text" (click)="remove()"><mk-icon name="trash" />{{ 'common.delete' | t }}</button>
      }
      <mk-state-switcher [state]="record.state()" [errorMessage]="record.loadError()" (retry)="reload()">
        <ng-template mkState="loading">
          <div class="skeleton"><mk-skeleton height="220px" radius="18px" /><mk-skeleton height="260px" radius="18px" /></div>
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
              <mk-form-section [title]="'sales.priceLists.identity' | t">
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
                <mk-field class="wide" for="kind" [label]="'sales.priceLists.kind' | t">
                  <mk-radio-group inputId="kind" formControlName="kind" appearance="segmented" [options]="kinds()" [ariaLabel]="'sales.priceLists.kind' | t" />
                </mk-field>
              </mk-form-section>
              <mk-form-section [title]="'sales.priceLists.scope' | t" [description]="'sales.priceLists.scopeHint' | t">
                <mk-field for="currencyCode" [label]="'sales.doc.currency' | t" [control]="form.controls.currencyCode" required>
                  <mk-currency-picker inputId="currencyCode" formControlName="currencyCode" />
                </mk-field>
                <mk-field for="companyId" [label]="'sales.priceLists.company' | t">
                  <mk-select inputId="companyId" formControlName="companyId" [options]="companies()" [placeholder]="'sales.priceLists.allCompanies' | t" clearable />
                </mk-field>
                <mk-field for="validFrom" [label]="'sales.masters.validFrom' | t" [control]="form.controls.validFrom">
                  <mk-date-picker inputId="validFrom" formControlName="validFrom" />
                </mk-field>
                <mk-field for="validTo" [label]="'sales.masters.validTo' | t" [control]="form.controls.validTo">
                  <mk-date-picker inputId="validTo" formControlName="validTo" [min]="form.controls.validFrom.value" />
                </mk-field>
                <div class="switches">
                  <mk-switch formControlName="isDefault" [label]="'sales.priceLists.isDefault' | t" />
                  <mk-switch formControlName="pricesIncludeTax" [label]="'sales.doc.pricesIncludeTax' | t" />
                </div>
                <mk-field for="notes" class="wide" [label]="'sales.doc.notes' | t" [control]="form.controls.notes">
                  <textarea mkInput autosize id="notes" formControlName="notes" rows="2" dir="auto"></textarea>
                </mk-field>
              </mk-form-section>
            </mk-form-layout>
          </form>

          <mk-line-editor
            class="lines"
            [lines]="form.controls.lines"
            [columns]="columns"
            [newLine]="newLine"
            [context]="{ currency: form.controls.currencyCode.value }"
            [readonly]="!canEdit()"
            [isBlank]="blank"
            titleKey="sales.priceLists.prices"
          >
            <ng-template mkLineCell="validFrom" let-line let-readonly="readonly">
              <mk-date-picker [formControl]="line.controls.validFrom" [readonly]="readonly" [ariaLabel]="'sales.masters.validFrom' | t" />
            </ng-template>
            <ng-template mkLineCell="validTo" let-line let-readonly="readonly">
              <mk-date-picker [formControl]="line.controls.validTo" [readonly]="readonly" [ariaLabel]="'sales.masters.validTo' | t" />
            </ng-template>
          </mk-line-editor>
          <mk-custom-fields #customFields entityType="sa.priceList" [entityId]="record.value()?.id ?? null" [readonly]="!canEdit()" />

          <mk-save-bar
            [visible]="canEdit() && (isNew() || record.dirty() > 0 || record.status() !== 'idle')"
            [dirty]="record.dirty()"
            [status]="record.status()"
            [error]="record.saveError()"
            [failures]="record.failures()"
            [label]="isNew() ? ('sales.priceLists.new' | t) : null"
            [saveLabel]="isNew() ? ('common.create' | t) : null"
            (save)="record.save()"
            (discard)="record.discard()"
          />
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styleUrl: './pricing.scss',
})
export class PriceListPage {
  private readonly api = inject(SalesApi);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly names = inject(SalesNames);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly router = inject(Router);

  readonly id = input<string | null>(null);

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly canEdit = computed(() => this.session.can(this.isNew() ? 'sa.priceLists.create' : 'sa.priceLists.edit', SALES_MODULE));
  protected readonly linesDirty = signal(false);
  protected readonly newLine = () => priceLine();
  protected readonly blank = (l: PriceLineForm) => !l.controls.itemId.value && l.controls.unitPrice.value === null;

  protected readonly form = inject(FormBuilder).nonNullable.group({
    code: ['', [Validators.required, Validators.maxLength(30)]],
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', Validators.maxLength(200)],
    kind: ['Retail' as PriceListKind],
    currencyCode: new FormControl<string | null>(null, Validators.required),
    companyId: new FormControl<string | null>(null),
    validFrom: new FormControl<string | null>(null),
    validTo: new FormControl<string | null>(null),
    isDefault: [false],
    pricesIncludeTax: [false],
    isActive: [true],
    notes: [''],
    lines: new FormArray<PriceLineForm>([priceLine()]),
  });

  protected readonly columns: LineColumn<PriceLineForm>[] = [
    { field: 'itemId', headerKey: 'lines.item', kind: 'item', width: '230px', purpose: 'sale', mobile: 'main' },
    { field: 'unitId', headerKey: 'lines.unit', kind: 'unit', width: '120px' },
    { field: 'minQuantity', headerKey: 'sales.priceLists.minQuantity', kind: 'quantity', width: '110px', min: 0 },
    { field: 'unitPrice', headerKey: 'lines.unitPrice', kind: 'money', width: '120px', min: 0 },
    { field: 'minimumPrice', headerKey: 'sales.priceLists.minimumPrice', kind: 'money', width: '120px', min: 0 },
    { field: 'validFrom', headerKey: 'sales.masters.validFrom', kind: 'custom', width: '150px' },
    { field: 'validTo', headerKey: 'sales.masters.validTo', kind: 'custom', width: '150px' },
  ];

  protected readonly kinds = computed<RadioOption<PriceListKind>[]>(() => {
    this.i18n.locale();
    return KINDS.map((k) => ({ value: k, label: this.i18n.t(`sales.priceLists.kinds.${k}`) }));
  });
  protected readonly companies = computed<SelectOption<string>[]>(() => this.branches.companies().map((c) => ({ value: c.id, label: this.i18n.name(c), icon: 'building' })));

  protected readonly record: MasterForm<PriceListDto> = masterForm<PriceListDto>(this.form, {
    load: () => this.api.priceList(this.id()!),
    apply: (l) => this.apply(l),
    save: () => (this.record.value() ? this.api.updatePriceList(this.record.value()!.id, this.body()) : this.api.createPriceList(this.body())),
    created: (l) => void this.router.navigate(['/sales/price-lists', l.id], { replaceUrl: true }),
    extraDirty: this.linesDirty,
  });
  protected readonly title = computed(() => (this.record.value() ? this.i18n.name(this.record.value()) : this.i18n.t('sales.priceLists.new')));

  constructor() {
    effect(() => {
      const isNew = this.isNew();
      this.id();
      untracked(() => void this.record.load(isNew));
    });
  }

  protected reload(): void {
    void this.record.load(this.isNew());
  }

  private apply(l: PriceListDto | null): void {
    this.form.reset({
      code: l?.code ?? '',
      nameAr: l?.nameAr ?? '',
      nameEn: l?.nameEn ?? '',
      kind: l?.kind ?? 'Retail',
      currencyCode: l?.currencyCode ?? this.branches.company()?.baseCurrency ?? null,
      companyId: l?.companyId ?? null,
      validFrom: l?.validFrom ?? null,
      validTo: l?.validTo ?? null,
      isDefault: l?.isDefault ?? false,
      pricesIncludeTax: l?.pricesIncludeTax ?? false,
      isActive: l?.isActive ?? true,
      notes: l?.notes ?? '',
    });
    const lines = new FormArray<PriceLineForm>([...(l?.lines ?? []).map((x) => priceLine(x)), priceLine()]);
    this.form.setControl('lines', lines);
    lines.events.subscribe(() => this.linesDirty.set(lines.dirty));
    this.linesDirty.set(false);
    if (this.canEdit()) this.form.enable();
    else this.form.disable();
  }

  private body(): SavePriceListRequest {
    const v = this.form.getRawValue();
    return {
      code: v.code.trim(),
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim() || null,
      kind: v.kind,
      currencyCode: v.currencyCode!,
      companyId: v.companyId,
      validFrom: v.validFrom,
      validTo: v.validTo,
      isDefault: v.isDefault,
      pricesIncludeTax: v.pricesIncludeTax,
      isActive: v.isActive,
      notes: v.notes.trim() || null,
      rowVersion: this.record.value()?.rowVersion ?? null,
      lines: v.lines
        .filter((l) => l.itemId && l.unitPrice !== null)
        .map((l) => ({ itemId: l.itemId!, unitId: l.unitId, minQuantity: l.minQuantity ?? 0, unitPrice: l.unitPrice!, minimumPrice: l.minimumPrice, validFrom: l.validFrom, validTo: l.validTo })),
    };
  }

  protected async remove(): Promise<void> {
    const l = this.record.value();
    if (!l) return;
    const ok = await this.confirm.ask({ titleKey: 'sales.masters.deleteTitle', messageKey: 'sales.masters.deleteText', params: { name: this.i18n.name(l) }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.deletePriceList(l.id);
      void this.names.loadPriceLists(true);
      this.notify.success('sales.masters.deleted', { name: this.i18n.name(l) });
      await this.router.navigateByUrl('/sales/price-lists');
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  hasUnsavedChanges(): boolean {
    return this.canEdit() && this.record.hasUnsavedChanges();
  }
}
