import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal, viewChild } from '@angular/core';
import { FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ApiError } from '../../../core/api/api-error';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { IssuePolicy, ItemCodeType, ItemDto, ItemTracking, ItemType, MasterDto, SaveItemRequest, TaxCategoryDto, UnitDto } from '../../../core/api/api-inventory.types';
import { ErrorMessages, applyServerErrors, serverErrorPaths } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { CustomFields } from '../../../shared/document/custom-fields';
import { HasUnsavedChanges, warnBeforeUnload } from '../../../shared/forms/unsaved-changes';
import { Lookups } from '../../../shared/lookups/lookups';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormLayout, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { Page } from '../../../shared/ui/page';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { SaveBar } from '../../../shared/ui/save-bar';
import { MkSelect } from '../../../shared/ui/select';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import type { SubmitStatus } from '../../../shared/ui/submit-button';
import { MkSwitch } from '../../../shared/ui/switch';
import { dirtyCounter } from '../../../shared/util/loadable';
import { INVENTORY_MODULE } from '../inventory.access';
import { categoryOptions } from '../masters/category-tree';
import { barcodeHint, barcodesProblem, duplicateOf, saveBodyOf, trackingRules, unitsProblem } from './item-body';

type UnitRow = FormGroup<{ unitId: FormControl<string | null>; factor: FormControl<number | null> }>;
type BarcodeRow = FormGroup<{ barcode: FormControl<string>; unitId: FormControl<string | null>; isPrimary: FormControl<boolean> }>;

const COUNTRIES = ['EG', 'SA', 'AE', 'KW', 'JO', 'TR', 'CN', 'IN', 'DE', 'IT', 'FR', 'US', 'GB', 'JP', 'KR', 'ID', 'TH', 'VN', 'BR'];

/**
 * An item (P9, SPEC §5.1): its names and classification, type and tracking (batches with expiry, or serials), units with how many base
 * units each holds, barcodes per unit, the tax category and e-invoice code, weighed-item and trade data, and whether it is active. Once it
 * has movements the server fixes what its ledger depends on; the form shows those fields locked.
 */
@Component({
  selector: 'mk-inv-item-form-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    Page,
    FormLayout,
    FormSection,
    Field,
    EnterNext,
    CustomFields,
    MkButton,
    MkIconButton,
    MkInput,
    MkNumberInput,
    MkRadioGroup,
    MkSelect,
    MkSwitch,
    Icon,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()">
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading">
          <div class="skeleton" aria-hidden="true">
            <mk-skeleton height="200px" radius="18px" />
            <mk-skeleton height="160px" radius="18px" />
            <mk-skeleton height="160px" radius="18px" />
          </div>
        </ng-template>
        <ng-template mkState="content">
          <form [formGroup]="form" mkEnterNext (ngSubmit)="save()" novalidate>
            <mk-form-layout>
              @if (conflict()) {
                <div class="banner" role="alert">
                  <mk-icon name="exclamation-triangle" [size]="18" /><span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
                  <button type="button" mkButton="text" size="sm" (click)="load()">{{ 'common.reload' | t }}</button>
                </div>
              }
              @if (item()?.hasMovements) {
                <p class="note"><mk-icon name="lock" [size]="16" />{{ 'inventory.items.lockedHint' | t }}</p>
              }
              @if (item()?.templateId; as templateId) {
                <p class="note"><mk-icon name="layers" [size]="16" /><a [routerLink]="['/inventory/items', templateId]">{{ 'inventory.items.variantOf' | t }}</a></p>
              }

              <mk-form-section [title]="'inventory.items.identity' | t">
                <mk-field for="nameAr" [label]="'inventory.fields.nameAr' | t" [control]="form.controls.nameAr" required>
                  <input mkInput id="nameAr" formControlName="nameAr" dir="rtl" lang="ar" />
                </mk-field>
                <mk-field for="nameEn" [label]="'inventory.fields.nameEn' | t" [control]="form.controls.nameEn">
                  <input mkInput id="nameEn" formControlName="nameEn" dir="ltr" lang="en" />
                </mk-field>
                <mk-field for="code" [label]="'inventory.fields.code' | t" [hint]="isNew() ? ('inventory.items.codeHint' | t) : null" [control]="form.controls.code">
                  <input mkInput id="code" formControlName="code" dir="ltr" autocomplete="off" spellcheck="false" />
                </mk-field>
                <mk-field for="categoryId" [label]="'inventory.fields.category' | t" [control]="form.controls.categoryId">
                  <mk-select inputId="categoryId" formControlName="categoryId" [options]="categoryList()" filter clearable />
                </mk-field>
                <mk-field for="groupId" [label]="'inventory.fields.group' | t" [hint]="'inventory.items.groupHint' | t" [control]="form.controls.groupId">
                  <mk-select inputId="groupId" formControlName="groupId" [options]="options(groups())" filter clearable />
                </mk-field>
                <mk-field for="brandId" [label]="'inventory.fields.brand' | t" [control]="form.controls.brandId">
                  <mk-select inputId="brandId" formControlName="brandId" [options]="options(brands())" filter clearable />
                </mk-field>
                <mk-field for="type" class="wide" [label]="'inventory.items.type' | t" [hint]="'inventory.items.typeHint.' + form.controls.type.value | t">
                  <mk-radio-group inputId="type" formControlName="type" appearance="segmented" [options]="types()" [ariaLabel]="'inventory.items.type' | t" />
                </mk-field>
              </mk-form-section>

              <mk-form-section [title]="'inventory.items.trackingTitle' | t" [description]="'inventory.items.trackingHint' | t">
                <mk-field for="tracking" [label]="'inventory.fields.tracking' | t" [control]="form.controls.tracking">
                  <mk-select inputId="tracking" formControlName="tracking" [options]="trackings()" />
                </mk-field>
                <mk-field for="issuePolicy" [label]="'inventory.items.issuePolicy' | t" [hint]="'inventory.items.issuePolicyHint' | t">
                  <mk-select inputId="issuePolicy" formControlName="issuePolicy" [options]="policies()" />
                </mk-field>
                @if (rules().expiry) {
                  <mk-switch class="wide" formControlName="hasExpiry" [label]="'inventory.items.hasExpiry' | t" />
                  @if (form.controls.hasExpiry.value) {
                    <mk-field for="expiryAlertDays" [label]="'inventory.items.alertDays' | t" [hint]="'inventory.items.alertDaysHint' | t" [control]="form.controls.expiryAlertDays">
                      <mk-number-input inputId="expiryAlertDays" formControlName="expiryAlertDays" [min]="0" [max]="3650" showButtons />
                    </mk-field>
                  }
                }
              </mk-form-section>

              <mk-form-section [title]="'inventory.items.unitsTitle' | t" [description]="'inventory.items.unitsHint' | t" [columns]="1">
                <div class="two">
                  <mk-field for="baseUnitId" [label]="'inventory.items.baseUnit' | t" [control]="form.controls.baseUnitId" required>
                    <mk-select inputId="baseUnitId" formControlName="baseUnitId" [options]="unitOptions()" filter />
                  </mk-field>
                </div>
                @if (form.controls.units.length) {
                  <ul class="rows" formArrayName="units">
                    @for (row of form.controls.units.controls; track row; let i = $index) {
                      <li class="row" [formGroupName]="i">
                        <mk-field class="grow" [for]="'unit-' + i" [label]="'lines.unit' | t" [control]="row.controls.unitId">
                          <mk-select [inputId]="'unit-' + i" formControlName="unitId" [options]="unitOptions()" filter />
                        </mk-field>
                        <mk-field [for]="'factor-' + i" [label]="'inventory.items.holds' | t: { unit: baseUnitName() }" [control]="row.controls.factor">
                          <mk-number-input [inputId]="'factor-' + i" formControlName="factor" [min]="0" [fractionDigits]="6" />
                        </mk-field>
                        <button type="button" mkIconButton [label]="'inventory.items.removeUnit' | t" [disabled]="form.disabled" (click)="form.controls.units.removeAt(i)"><mk-icon name="trash" /></button>
                      </li>
                    }
                  </ul>
                }
                @if (unitProblem(); as code) {
                  <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ 'inventory.items.unitProblems.' + code | t }}</p>
                }
                @if (!form.disabled) {
                  <button type="button" mkButton="text" size="sm" class="add" (click)="addUnit()"><mk-icon name="plus" [size]="16" />{{ 'inventory.items.addUnit' | t }}</button>
                }
                @if (form.controls.units.length) {
                  <div class="two">
                    <mk-field for="purchaseUnitId" [label]="'inventory.items.purchaseUnit' | t" [control]="form.controls.purchaseUnitId">
                      <mk-select inputId="purchaseUnitId" formControlName="purchaseUnitId" [options]="ownUnits()" clearable />
                    </mk-field>
                    <mk-field for="salesUnitId" [label]="'inventory.items.salesUnit' | t" [control]="form.controls.salesUnitId">
                      <mk-select inputId="salesUnitId" formControlName="salesUnitId" [options]="ownUnits()" clearable />
                    </mk-field>
                  </div>
                }
              </mk-form-section>

              @if (!form.controls.isTemplate.value) {
                <mk-form-section [title]="'inventory.items.barcodesTitle' | t" [description]="'inventory.items.barcodesHint' | t" [columns]="1">
                  @if (form.controls.barcodes.length) {
                    <ul class="rows" formArrayName="barcodes">
                      @for (row of form.controls.barcodes.controls; track row; let i = $index) {
                        <li class="row" [formGroupName]="i">
                          <mk-field class="grow" [for]="'barcode-' + i" [label]="'inventory.fields.barcode' | t" [hint]="hintOf(row) === 'badCheckDigit' ? ('inventory.items.badCheckDigit' | t) : null" [control]="row.controls.barcode">
                            <input mkInput [id]="'barcode-' + i" formControlName="barcode" dir="ltr" autocomplete="off" spellcheck="false" />
                          </mk-field>
                          <mk-field [for]="'barcode-unit-' + i" [label]="'lines.unit' | t">
                            <mk-select [inputId]="'barcode-unit-' + i" formControlName="unitId" [options]="ownUnits()" />
                          </mk-field>
                          <mk-switch class="main-switch" [value]="row.controls.isPrimary.value" (valueChange)="setPrimary(i, $event)" [label]="'inventory.items.mainBarcode' | t" />
                          <button type="button" mkIconButton [label]="'inventory.items.removeBarcode' | t" [disabled]="form.disabled" (click)="form.controls.barcodes.removeAt(i)"><mk-icon name="trash" /></button>
                        </li>
                      }
                    </ul>
                  }
                  @if (barcodeProblem(); as code) {
                    <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ 'inventory.items.barcodeProblems.' + code | t }}</p>
                  }
                  @if (!form.disabled) {
                    <button type="button" mkButton="text" size="sm" class="add" (click)="addBarcode()"><mk-icon name="plus" [size]="16" />{{ 'inventory.items.addBarcode' | t }}</button>
                  }
                </mk-form-section>
              }

              <mk-form-section [title]="'inventory.items.taxTitle' | t" [description]="'inventory.items.taxHint' | t">
                @if (taxCategories().length) {
                  <mk-field for="taxCategoryId" [label]="'inventory.items.taxCategory' | t" [control]="form.controls.taxCategoryId">
                    <mk-select inputId="taxCategoryId" formControlName="taxCategoryId" [options]="options(taxCategories())" filter clearable />
                  </mk-field>
                }
                <mk-field for="taxCodeType" [label]="'inventory.items.codeType' | t" [control]="form.controls.taxCodeType">
                  <mk-select inputId="taxCodeType" formControlName="taxCodeType" [options]="codeTypes()" clearable />
                </mk-field>
                <mk-field for="taxItemCode" [label]="'inventory.items.itemCode' | t" [hint]="form.controls.taxCodeType.value === 'EGS' ? ('inventory.items.egsHint' | t) : null" [control]="form.controls.taxItemCode">
                  <input mkInput id="taxItemCode" formControlName="taxItemCode" dir="ltr" autocomplete="off" spellcheck="false" />
                </mk-field>
                <mk-field for="hsCode" [label]="'inventory.items.hsCode' | t" [control]="form.controls.hsCode">
                  <input mkInput id="hsCode" formControlName="hsCode" dir="ltr" inputmode="numeric" />
                </mk-field>
                <mk-field for="countryOfOrigin" [label]="'inventory.items.origin' | t" [control]="form.controls.countryOfOrigin">
                  <mk-select inputId="countryOfOrigin" formControlName="countryOfOrigin" [options]="countries()" filter clearable />
                </mk-field>
              </mk-form-section>

              <mk-form-section [title]="'inventory.items.physicalTitle' | t">
                <mk-field for="weight" [label]="'inventory.items.weight' | t" [control]="form.controls.weight">
                  <mk-number-input inputId="weight" formControlName="weight" [min]="0" [fractionDigits]="6" />
                </mk-field>
                <mk-field for="volume" [label]="'inventory.items.volume' | t" [control]="form.controls.volume">
                  <mk-number-input inputId="volume" formControlName="volume" [min]="0" [fractionDigits]="6" />
                </mk-field>
                <mk-switch class="wide" formControlName="isWeighed" [label]="'inventory.items.weighed' | t" />
                @if (form.controls.isWeighed.value) {
                  <mk-field for="scaleCode" [label]="'inventory.items.scaleCode' | t" [hint]="'inventory.items.scaleCodeHint' | t" [control]="form.controls.scaleCode">
                    <input mkInput id="scaleCode" formControlName="scaleCode" dir="ltr" inputmode="numeric" />
                  </mk-field>
                }
                @if (!form.controls.isTemplate.value) {
                  <mk-field for="size" [label]="'inventory.items.size' | t" [control]="form.controls.size"><input mkInput id="size" formControlName="size" dir="auto" /></mk-field>
                  <mk-field for="color" [label]="'inventory.items.color' | t" [control]="form.controls.color"><input mkInput id="color" formControlName="color" dir="auto" /></mk-field>
                  <mk-field for="packSize" [label]="'inventory.items.packSize' | t" [control]="form.controls.packSize"><input mkInput id="packSize" formControlName="packSize" dir="auto" /></mk-field>
                }
              </mk-form-section>

              <mk-form-section [title]="'inventory.items.statusTitle' | t">
                <mk-switch formControlName="isActive" [label]="'inventory.items.active' | t" />
                <mk-switch formControlName="purchaseBlocked" [label]="'inventory.items.purchaseBlocked' | t" />
                <mk-switch formControlName="salesBlocked" [label]="'inventory.items.salesBlocked' | t" />
                @if (!item()?.templateId) {
                  <mk-switch formControlName="isTemplate" [label]="'inventory.items.isTemplate' | t" />
                }
                <mk-field for="description" class="wide" [label]="'inventory.fields.description' | t" [control]="form.controls.description">
                  <textarea mkInput autosize id="description" formControlName="description" rows="2" dir="auto"></textarea>
                </mk-field>
                <mk-field for="notes" class="wide" [label]="'inventory.fields.notes' | t" [control]="form.controls.notes">
                  <textarea mkInput autosize id="notes" formControlName="notes" rows="2" dir="auto"></textarea>
                </mk-field>
              </mk-form-section>

              <mk-custom-fields #fields entityType="inv.item" [entityId]="item()?.id ?? null" [readonly]="!canEdit()" />
            </mk-form-layout>
          </form>
          <mk-save-bar
            [visible]="canEdit() && (isNew() || dirty.count() > 0 || status() !== 'idle')"
            [dirty]="dirty.count()"
            [status]="status()"
            [error]="saveError()"
            [failures]="failures()"
            [label]="isNew() ? ('inventory.items.newTitle' | t) : null"
            [saveLabel]="isNew() ? ('common.create' | t) : null"
            (save)="save()"
            (discard)="discard()"
          />
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styles: `
    .skeleton { display: grid; gap: 16px; max-inline-size: 880px; }
    .banner { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: var(--mk-field-radius); background: var(--mk-danger); color: var(--mk-on-danger); font: var(--mk-body-m); }
    .banner span { flex: 1; }
    .note { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .note a { color: var(--mk-primary); }
    .two { display: grid; gap: 16px 20px; grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr)); }
    .rows { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
    .row { display: flex; flex-wrap: wrap; align-items: end; gap: 10px; }
    .row mk-field { flex: 1 1 140px; }
    .row .grow { flex: 2 1 200px; }
    .main-switch { align-self: center; }
    .add { justify-self: start; }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class ItemFormPage implements OnInit, HasUnsavedChanges {
  private readonly api = inject(InventoryApi);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly session = inject(SessionService);
  private readonly lookups = inject(Lookups);
  private readonly fb = inject(FormBuilder).nonNullable;
  private readonly fields = viewChild<CustomFields>('fields');

  readonly id = input<string | null>(null);
  /** Query parameter: the item to copy from. */
  readonly from = input<string | null>(null);

  protected readonly item = signal<ItemDto | null>(null);
  protected readonly loaded = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly saveError = signal<string | null>(null);
  protected readonly unitProblem = signal<ReturnType<typeof unitsProblem>>(null);
  protected readonly barcodeProblem = signal<ReturnType<typeof barcodesProblem>>(null);
  private readonly tick = signal(0);

  protected readonly units = signal<UnitDto[]>([]);
  protected readonly categories = signal<MasterDto[]>([]);
  protected readonly groups = signal<MasterDto[]>([]);
  protected readonly brands = signal<MasterDto[]>([]);
  protected readonly taxCategories = signal<TaxCategoryDto[]>([]);

  protected readonly form = this.fb.group({
    code: ['', Validators.maxLength(50)],
    nameAr: ['', [Validators.required, Validators.maxLength(250)]],
    nameEn: ['', Validators.maxLength(250)],
    type: ['Stockable' as ItemType],
    tracking: ['None' as ItemTracking],
    hasExpiry: [false],
    expiryAlertDays: [null as number | null],
    issuePolicy: [null as IssuePolicy | null],
    categoryId: [null as string | null],
    groupId: [null as string | null],
    brandId: [null as string | null],
    baseUnitId: [null as string | null, Validators.required],
    units: this.fb.array<UnitRow>([]),
    purchaseUnitId: [null as string | null],
    salesUnitId: [null as string | null],
    barcodes: this.fb.array<BarcodeRow>([]),
    taxCategoryId: [null as string | null],
    taxCodeType: [null as ItemCodeType | null],
    taxItemCode: ['', Validators.maxLength(120)],
    hsCode: ['', Validators.maxLength(20)],
    countryOfOrigin: [null as string | null],
    weight: [null as number | null],
    volume: [null as number | null],
    isWeighed: [false],
    scaleCode: ['', [Validators.maxLength(8), Validators.pattern(/^\d*$/)]],
    size: ['', Validators.maxLength(50)],
    color: ['', Validators.maxLength(50)],
    packSize: ['', Validators.maxLength(50)],
    isActive: [true],
    purchaseBlocked: [false],
    salesBlocked: [false],
    isTemplate: [false],
    description: ['', Validators.maxLength(2000)],
    notes: ['', Validators.maxLength(2000)],
  });
  protected readonly dirty = dirtyCounter(this.form);

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly canEdit = computed(() => this.session.can(this.isNew() ? 'inv.items.create' : 'inv.items.edit', INVENTORY_MODULE));
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.loaded() ? 'content' : 'loading'));
  protected readonly title = computed(() => {
    const item = this.item();
    return item ? `${item.code} · ${this.i18n.name(item)}` : this.i18n.t('inventory.items.newTitle');
  });
  protected readonly rules = computed(() => {
    this.tick();
    return trackingRules(this.form.controls.type.value, this.form.controls.tracking.value);
  });

  protected readonly types = computed(() => (['Stockable', 'Service', 'Consumable'] as const).map((value) => ({ value, label: this.i18n.t(`inventory.items.types.${value}`), disabled: !!this.item()?.hasMovements })));
  protected readonly trackings = computed(() => (['None', 'Batch', 'Serial'] as const).map((value) => ({ value, label: this.i18n.t(`inventory.items.trackings.${value}`) })));
  protected readonly policies = computed(() => [
    { value: null as IssuePolicy | null, label: this.i18n.t('inventory.policies.default') },
    ...(['Fefo', 'Fifo'] as const).map((value) => ({ value: value as IssuePolicy | null, label: this.i18n.t(`inventory.policies.${value}`) })),
  ]);
  protected readonly codeTypes = computed(() => (['GS1', 'EGS'] as const).map((value) => ({ value, label: value })));
  protected readonly unitOptions = computed(() => this.units().filter((u) => u.isActive || u.id === this.item()?.baseUnitId || this.item()?.units.some((x) => x.unitId === u.id)).map((u) => ({ value: u.id, label: this.i18n.name(u), hint: u.code })));
  protected readonly categoryList = computed(() => categoryOptions(this.categories(), (c) => this.i18n.name(c)));
  protected readonly countries = computed(() => {
    const names = new Intl.DisplayNames([this.i18n.locale()], { type: 'region' });
    const stored = this.item()?.countryOfOrigin;
    return [...new Set([...COUNTRIES, ...(stored ? [stored] : [])])].map((code) => ({ value: code, label: names.of(code) ?? code, hint: code }));
  });
  /** The item's own units: the base unit and the others. */
  protected readonly ownUnits = computed(() => {
    this.tick();
    const ids = [this.form.controls.baseUnitId.value, ...this.form.controls.units.controls.map((r) => r.controls.unitId.value)];
    return this.unitOptions().filter((o) => ids.includes(o.value));
  });
  protected readonly baseUnitName = computed(() => {
    this.tick();
    return this.unitOptions().find((o) => o.value === this.form.controls.baseUnitId.value)?.label ?? '';
  });

  constructor() {
    this.form.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
    this.form.controls.type.valueChanges.subscribe((type) => {
      if (type !== 'Stockable') this.form.patchValue({ tracking: 'None', hasExpiry: false });
      this.lockTracking();
    });
    this.form.controls.tracking.valueChanges.subscribe((tracking) => {
      if (tracking !== 'Batch' && this.form.controls.hasExpiry.value) this.form.controls.hasExpiry.setValue(false);
    });
    this.form.controls.isWeighed.valueChanges.subscribe((on) => {
      if (!on) this.form.controls.scaleCode.setValue('');
    });
    warnBeforeUnload(() => this.hasUnsavedChanges());
  }

  ngOnInit(): void {
    void this.load();
  }

  hasUnsavedChanges = (): boolean => this.canEdit() && this.dirty.count() > 0;

  protected options(list: readonly { id: string; code: string; nameAr: string; nameEn: string; isActive: boolean }[]) {
    return list.map((m) => ({ value: m.id, label: this.i18n.name(m), hint: m.code, disabled: !m.isActive }));
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    this.conflict.set(false);
    const none = <T>() => [] as T[];
    try {
      const source = this.isNew() ? this.from() : this.id();
      const [item, units, categories, groups, brands, tax] = await Promise.all([
        source ? this.api.item(source) : Promise.resolve(null),
        this.api.units().catch(() => none<UnitDto>()),
        this.api.masters('categories').catch(() => none<MasterDto>()),
        this.api.masters('groups').catch(() => none<MasterDto>()),
        this.api.masters('brands').catch(() => none<MasterDto>()),
        this.api.taxCategories().catch(() => none<TaxCategoryDto>()),
      ]);
      this.units.set(units);
      this.categories.set(categories);
      this.groups.set(groups);
      this.brands.set(brands);
      this.taxCategories.set(tax);
      if (this.isNew()) {
        this.item.set(null);
        this.show(item ? duplicateOf(item) : null);
        if (item) this.form.markAsDirty();
      } else if (item) {
        this.apply(item);
      }
      this.loaded.set(true);
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private apply(item: ItemDto): void {
    this.item.set(item);
    this.show(saveBodyOf(item));
  }

  private show(v: SaveItemRequest | null): void {
    this.form.enable({ emitEvent: false });
    this.form.controls.units.clear({ emitEvent: false });
    this.form.controls.barcodes.clear({ emitEvent: false });
    for (const u of v?.units ?? []) this.form.controls.units.push(this.unitRow(u.unitId, u.factor), { emitEvent: false });
    for (const b of v?.barcodes ?? []) this.form.controls.barcodes.push(this.barcodeRow(b.barcode, b.unitId ?? v?.baseUnitId ?? null, b.isPrimary ?? false), { emitEvent: false });
    this.form.patchValue({
      code: v?.code ?? '',
      nameAr: v?.nameAr ?? '',
      nameEn: v?.nameEn ?? '',
      type: v?.type ?? 'Stockable',
      tracking: v?.tracking ?? 'None',
      hasExpiry: v?.hasExpiry ?? false,
      expiryAlertDays: v?.expiryAlertDays ?? null,
      issuePolicy: v?.issuePolicy ?? null,
      categoryId: v?.categoryId ?? null,
      groupId: v?.groupId ?? null,
      brandId: v?.brandId ?? null,
      baseUnitId: v?.baseUnitId ?? this.units().find((u) => u.code === 'PCS')?.id ?? null,
      purchaseUnitId: v?.purchaseUnitId ?? null,
      salesUnitId: v?.salesUnitId ?? null,
      taxCategoryId: v?.taxCategoryId ?? null,
      taxCodeType: v?.taxCodeType ?? null,
      taxItemCode: v?.taxItemCode ?? '',
      hsCode: v?.hsCode ?? '',
      countryOfOrigin: v?.countryOfOrigin ?? null,
      weight: v?.weight ?? null,
      volume: v?.volume ?? null,
      isWeighed: v?.isWeighed ?? false,
      scaleCode: v?.scaleCode ?? '',
      size: v?.size ?? '',
      color: v?.color ?? '',
      packSize: v?.packSize ?? '',
      isActive: v?.isActive ?? true,
      purchaseBlocked: v?.purchaseBlocked ?? false,
      salesBlocked: v?.salesBlocked ?? false,
      isTemplate: v?.isTemplate ?? false,
      description: v?.description ?? '',
      notes: v?.notes ?? '',
    });
    if (!this.canEdit()) this.form.disable({ emitEvent: false });
    else {
      this.lockTracking();
      if (this.item()?.hasMovements) for (const name of ['type', 'tracking', 'hasExpiry', 'baseUnitId', 'groupId', 'isTemplate'] as const) this.form.controls[name].disable({ emitEvent: false });
    }
    this.dirty.markPristine();
    this.tick.update((n) => n + 1);
  }

  /** Only stockable items are tracked. */
  private lockTracking(): void {
    const tracking = this.form.controls.tracking;
    if (this.form.disabled || this.item()?.hasMovements) return;
    if (this.form.controls.type.value === 'Stockable') tracking.enable({ emitEvent: false });
    else tracking.disable({ emitEvent: false });
  }

  // ---- Units and barcodes --------------------------------------------------------------------

  private unitRow(unitId: string | null = null, factor: number | null = null): UnitRow {
    return new FormGroup({ unitId: new FormControl<string | null>(unitId, [Validators.required]), factor: new FormControl<number | null>(factor, [Validators.required]) });
  }

  private barcodeRow(barcode = '', unitId: string | null = null, isPrimary = false): BarcodeRow {
    return new FormGroup({
      barcode: new FormControl(barcode, { nonNullable: true, validators: [Validators.required, Validators.maxLength(60)] }),
      unitId: new FormControl<string | null>(unitId),
      isPrimary: new FormControl(isPrimary, { nonNullable: true }),
    });
  }

  protected addUnit(): void {
    this.form.controls.units.push(this.unitRow());
    setTimeout(() => document.getElementById(`unit-${this.form.controls.units.length - 1}`)?.focus());
  }

  protected addBarcode(): void {
    this.form.controls.barcodes.push(this.barcodeRow('', this.form.controls.baseUnitId.value, this.form.controls.barcodes.length === 0));
    setTimeout(() => document.getElementById(`barcode-${this.form.controls.barcodes.length - 1}`)?.focus());
  }

  protected setPrimary(index: number, on: boolean): void {
    this.form.controls.barcodes.controls.forEach((row, i) => row.controls.isPrimary.setValue(on && i === index));
  }

  protected hintOf(row: BarcodeRow): string {
    this.tick(); // the value of a row, read again on every change of the form
    return barcodeHint(row.controls.barcode.value);
  }

  // ---- Saving --------------------------------------------------------------------------------

  protected discard(): void {
    this.saveError.set(null);
    const item = this.item();
    if (item) this.apply(item);
    else void this.router.navigateByUrl('/inventory/items');
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    this.conflict.set(false);
    const v = this.form.getRawValue();
    this.unitProblem.set(unitsProblem(v.baseUnitId, v.units));
    this.barcodeProblem.set(barcodesProblem(v.barcodes));
    const fieldsOk = this.fields()?.validate() ?? true;
    if (this.form.invalid || !fieldsOk || this.unitProblem() || this.barcodeProblem()) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      this.showFirstError();
      return;
    }
    const text = (value: string) => value.trim() || null;
    const body: SaveItemRequest = {
      ...v,
      code: text(v.code),
      nameAr: v.nameAr.trim(),
      nameEn: text(v.nameEn),
      baseUnitId: v.baseUnitId ?? '',
      units: v.units.map((u) => ({ unitId: u.unitId ?? '', factor: u.factor ?? 0 })),
      barcodes: v.isTemplate ? [] : v.barcodes.map((b) => ({ barcode: b.barcode.trim(), unitId: b.unitId === v.baseUnitId ? null : b.unitId, isPrimary: b.isPrimary })),
      taxItemCode: v.taxCodeType ? text(v.taxItemCode) : null,
      hsCode: text(v.hsCode),
      scaleCode: v.isWeighed ? text(v.scaleCode) : null,
      size: text(v.size),
      color: text(v.color),
      packSize: text(v.packSize),
      description: text(v.description),
      notes: text(v.notes),
      rowVersion: this.item()?.rowVersion ?? null,
    };
    this.status.set('loading');
    try {
      const saved = this.isNew() ? await this.api.createItem(body) : await this.api.updateItem(this.id()!, body);
      const ok = await (this.fields()?.save(saved.id) ?? Promise.resolve(true));
      this.lookups.invalidate('items');
      this.status.set('success');
      setTimeout(() => this.status.set('idle'), 1200);
      this.dirty.markPristine();
      if (ok) {
        this.notify.success(this.isNew() ? 'inventory.items.created' : 'inventory.items.saved', { code: saved.code });
        await this.router.navigate(['/inventory/items', saved.id], { replaceUrl: true });
      } else {
        this.apply(saved);
      }
    } catch (failure) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      const error = ApiError.from(failure);
      if (error.code === 'CONCURRENCY_CONFLICT') this.conflict.set(true);
      const paths = serverErrorPaths(failure);
      // A taken barcode is marked on its row.
      const taken = typeof error.details['barcode'] === 'string' ? String(error.details['barcode']) : null;
      const row = taken ? this.form.controls.barcodes.controls.find((r) => r.controls.barcode.value.trim() === taken) : undefined;
      if (row) {
        row.controls.barcode.setErrors({ server: error.code });
        row.controls.barcode.markAsTouched();
      }
      const onFields = applyServerErrors(this.form, failure);
      this.saveError.set(onFields && Object.keys(paths).length ? this.i18n.t('errors.VALIDATION_FAILED') : this.errors.describe(failure));
      this.showFirstError();
    }
  }

  private showFirstError(): void {
    setTimeout(() => document.querySelector<HTMLElement>('mk-inv-item-form-page .mk-field--invalid, mk-inv-item-form-page .problem')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  }
}
