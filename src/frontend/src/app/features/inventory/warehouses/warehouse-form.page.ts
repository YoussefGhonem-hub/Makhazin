import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal, viewChild } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { ApiError } from '../../../core/api/api-error';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { IssuePolicy, LocationInfo, WarehouseDto } from '../../../core/api/api-inventory.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { CustomFields } from '../../../shared/document/custom-fields';
import { HasUnsavedChanges, warnBeforeUnload } from '../../../shared/forms/unsaved-changes';
import { Lookups } from '../../../shared/lookups/lookups';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormLayout, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { MenuItem } from '../../../shared/ui/menu';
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
import { InvNames } from '../shared/inv-names';

type NegativeChoice = 'company' | 'allow' | 'refuse';
const AUTOMATIC: readonly string[] = ['Default', 'Receiving', 'Quality', 'Damaged', 'InTransit', 'Packing', 'Output'];

/** The negative-stock choice of a warehouse and the value the API keeps (null: the company's setting). Pure. */
export function negativeOf(value: boolean | null | undefined): NegativeChoice {
  return value === true ? 'allow' : value === false ? 'refuse' : 'company';
}
export function negativeValue(choice: NegativeChoice): boolean | null {
  return choice === 'allow' ? true : choice === 'refuse' ? false : null;
}

/**
 * A warehouse (P9–P10, SPEC §5.2): its branch, whether it keeps stock in bins, its receipt and delivery steps, whether transfers to it go
 * through In Transit, its issue rule and negative-stock choice, and its locations — the automatic ones it gets on creation, and the bins
 * and sales-rep custody locations added here.
 */
@Component({
  selector: 'mk-inv-warehouse-form-page',
  imports: [ReactiveFormsModule, TranslatePipe, Page, FormLayout, FormSection, Field, EnterNext, CustomFields, DataGrid, GridCell, MkDialog, MkDialogFooter, MkButton, MkInput, MkRadioGroup, MkSelect, MkSwitch, Badge, Icon, SaveBar, Skeleton, StateSwitcher, StateTemplate],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()">
      @if (warehouse() && canEdit()) {
        <button mkActions type="button" mkButton="danger-text" (click)="remove()"><mk-icon name="trash" />{{ 'common.delete' | t }}</button>
      }
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading"><mk-skeleton height="320px" radius="18px" /></ng-template>
        <ng-template mkState="content">
          <form [formGroup]="form" mkEnterNext (ngSubmit)="save()" novalidate>
            <mk-form-layout>
              @if (conflict()) {
                <div class="banner" role="alert"><mk-icon name="exclamation-triangle" [size]="18" /><span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span><button type="button" mkButton="text" size="sm" (click)="load()">{{ 'common.reload' | t }}</button></div>
              }
              <mk-form-section [title]="'inventory.warehouses.identity' | t">
                <mk-field for="w-ar" [label]="'inventory.fields.nameAr' | t" [control]="form.controls.nameAr" required><input mkInput id="w-ar" formControlName="nameAr" dir="rtl" lang="ar" /></mk-field>
                <mk-field for="w-en" [label]="'inventory.fields.nameEn' | t" [control]="form.controls.nameEn"><input mkInput id="w-en" formControlName="nameEn" dir="ltr" lang="en" /></mk-field>
                <mk-field for="w-code" [label]="'inventory.fields.code' | t" [hint]="isNew() ? ('inventory.warehouses.codeHint' | t) : null" [control]="form.controls.code"><input mkInput id="w-code" formControlName="code" dir="ltr" autocomplete="off" /></mk-field>
                <mk-field for="w-branch" [label]="'inventory.fields.branch' | t" [control]="form.controls.branchId" required>
                  <mk-select inputId="w-branch" formControlName="branchId" [options]="branchOptions()" filter />
                </mk-field>
                <mk-field for="w-address" class="wide" [label]="'inventory.warehouses.address' | t" [control]="form.controls.address"><input mkInput id="w-address" formControlName="address" dir="auto" /></mk-field>
              </mk-form-section>

              <mk-form-section [title]="'inventory.warehouses.work' | t" [description]="'inventory.warehouses.workHint' | t">
                <mk-field for="w-receipt" [label]="'inventory.warehouses.receiptSteps' | t" [hint]="'inventory.warehouses.receiptHint.' + form.controls.receiptSteps.value | t">
                  <mk-radio-group inputId="w-receipt" formControlName="receiptSteps" appearance="segmented" [options]="stepOptions()" [ariaLabel]="'inventory.warehouses.receiptSteps' | t" />
                </mk-field>
                <mk-field for="w-delivery" [label]="'inventory.warehouses.deliverySteps' | t" [hint]="'inventory.warehouses.deliveryHint.' + form.controls.deliverySteps.value | t">
                  <mk-radio-group inputId="w-delivery" formControlName="deliverySteps" appearance="segmented" [options]="stepOptions()" [ariaLabel]="'inventory.warehouses.deliverySteps' | t" />
                </mk-field>
                <mk-field for="w-policy" [label]="'inventory.items.issuePolicy' | t" [hint]="'inventory.warehouses.policyHint' | t">
                  <mk-select inputId="w-policy" formControlName="issuePolicy" [options]="policies()" />
                </mk-field>
                <mk-field for="w-negative" [label]="'inventory.warehouses.negative' | t" [hint]="'inventory.warehouses.negativeHint' | t">
                  <mk-select inputId="w-negative" formControlName="negative" [options]="negatives()" />
                </mk-field>
                <mk-switch formControlName="usesBins" [label]="'inventory.warehouses.usesBins' | t" />
                <mk-switch formControlName="transitTransfers" [label]="'inventory.warehouses.transit' | t" />
                <mk-switch formControlName="isActive" [label]="'common.active' | t" />
                <mk-field for="w-notes" class="wide" [label]="'inventory.fields.notes' | t" [control]="form.controls.notes"><textarea mkInput autosize id="w-notes" formControlName="notes" rows="2" dir="auto"></textarea></mk-field>
              </mk-form-section>

              @if (warehouse(); as w) {
                <section class="panel" aria-labelledby="w-locations">
                  <div class="panel-head">
                    <h2 id="w-locations">{{ 'inventory.warehouses.locations' | t }}</h2>
                    @if (canEdit()) {
                      <button type="button" mkButton="tonal" size="sm" (click)="openLocation(null)"><mk-icon name="plus" />{{ 'inventory.warehouses.addLocation' | t }}</button>
                    }
                  </div>
                  <p class="hint">{{ 'inventory.warehouses.locationsHint' | t }}</p>
                  <mk-data-grid gridId="inv.warehouse.locations" [rows]="locations()" [columns]="locationColumns()" [savedFilters]="null" [rowActions]="canEdit() ? locationActions : null" [clickable]="canEdit()" [emptyTitle]="'inventory.warehouses.noLocations' | t" (rowClick)="openLocation($event)">
                    <ng-template mkCell="isActive" let-row>
                      <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
                    </ng-template>
                  </mk-data-grid>
                </section>
                <mk-custom-fields #fields entityType="inv.warehouse" [entityId]="w.id" [readonly]="!canEdit()" />
              } @else {
                <mk-custom-fields #fields entityType="inv.warehouse" [entityId]="null" />
              }
            </mk-form-layout>
          </form>
          <mk-save-bar [visible]="canEdit() && (isNew() || dirty.count() > 0 || status() !== 'idle')" [dirty]="dirty.count()" [status]="status()" [error]="saveError()" [failures]="failures()" [saveLabel]="isNew() ? ('common.create' | t) : null" (save)="save()" (discard)="discard()" />
        </ng-template>
      </mk-state-switcher>
    </mk-page>

    <mk-dialog [(visible)]="locating" [header]="(currentLocation() ? 'inventory.warehouses.editLocation' : 'inventory.warehouses.addLocation') | t" width="30rem">
      <form id="mk-inv-location" class="form" [formGroup]="locationForm" (ngSubmit)="saveLocation()" novalidate>
        <div class="two">
          <mk-field for="l-code" [label]="'inventory.fields.code' | t" [control]="locationForm.controls.code" required><input mkInput id="l-code" formControlName="code" dir="ltr" autocomplete="off" /></mk-field>
          @if (!automatic()) {
            <mk-field for="l-kind" [label]="'inventory.fields.locationKind' | t">
              <mk-select inputId="l-kind" formControlName="kind" [options]="kinds()" />
            </mk-field>
          }
          <mk-field for="l-ar" [label]="'inventory.fields.nameAr' | t" [control]="locationForm.controls.nameAr" required><input mkInput id="l-ar" formControlName="nameAr" dir="rtl" lang="ar" /></mk-field>
          <mk-field for="l-en" [label]="'inventory.fields.nameEn' | t" [control]="locationForm.controls.nameEn"><input mkInput id="l-en" formControlName="nameEn" dir="ltr" lang="en" /></mk-field>
          <mk-field for="l-aisle" [label]="'inventory.warehouses.aisle' | t" [control]="locationForm.controls.aisle"><input mkInput id="l-aisle" formControlName="aisle" dir="ltr" /></mk-field>
          <mk-field for="l-rack" [label]="'inventory.warehouses.rack' | t" [control]="locationForm.controls.rack"><input mkInput id="l-rack" formControlName="rack" dir="ltr" /></mk-field>
          <mk-field for="l-bin" [label]="'inventory.warehouses.bin' | t" [control]="locationForm.controls.bin"><input mkInput id="l-bin" formControlName="bin" dir="ltr" /></mk-field>
          @if (!automatic()) {
            <mk-switch class="wide" formControlName="isActive" [label]="'common.active' | t" />
          }
        </div>
        @if (locationError()) {
          <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ locationError() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="locating.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="mk-inv-location" mkButton="filled" [loading]="savingLocation()">{{ 'common.save' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .banner { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: var(--mk-field-radius); background: var(--mk-danger); color: var(--mk-on-danger); font: var(--mk-body-m); }
    .banner span { flex: 1; }
    .panel { display: grid; gap: 10px; padding: 16px 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); min-inline-size: 0; }
    :host-context([data-density='desktop']) .panel { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .panel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    h2 { margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .form { display: grid; gap: 14px; }
    .two { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr)); }
    .two .wide { grid-column: 1 / -1; }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class WarehouseFormPage implements OnInit, HasUnsavedChanges {
  private readonly api = inject(InventoryApi);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly lookups = inject(Lookups);
  private readonly names = inject(InvNames);
  private readonly fields = viewChild<CustomFields>('fields');

  readonly id = input<string | null>(null);
  protected readonly warehouse = signal<WarehouseDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly loaded = signal(false);
  protected readonly conflict = signal(false);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly failures = signal(0);
  protected readonly locating = signal(false);
  protected readonly currentLocation = signal<LocationInfo | null>(null);
  protected readonly savingLocation = signal(false);
  protected readonly locationError = signal<string | null>(null);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    code: ['', Validators.maxLength(30)],
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', Validators.maxLength(200)],
    branchId: [null as string | null, Validators.required],
    address: ['', Validators.maxLength(500)],
    notes: ['', Validators.maxLength(1000)],
    usesBins: [false],
    isActive: [true],
    receiptSteps: [1],
    deliverySteps: [1],
    transitTransfers: [false],
    issuePolicy: [null as IssuePolicy | null],
    negative: ['company' as NegativeChoice],
  });
  protected readonly dirty = dirtyCounter(this.form);
  protected readonly locationForm = inject(FormBuilder).nonNullable.group({
    code: ['', [Validators.required, Validators.maxLength(30)]],
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', Validators.maxLength(200)],
    kind: ['Bin' as 'Bin' | 'SalesRepCustody'],
    aisle: ['', Validators.maxLength(20)],
    rack: ['', Validators.maxLength(20)],
    bin: ['', Validators.maxLength(20)],
    isActive: [true],
  });

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly canEdit = computed(() => this.session.can(this.isNew() ? 'inv.warehouses.create' : 'inv.warehouses.edit', INVENTORY_MODULE));
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.loaded() ? 'content' : 'loading'));
  protected readonly title = computed(() => {
    const w = this.warehouse();
    return w ? `${w.code} · ${this.i18n.name(w)}` : this.i18n.t('inventory.warehouses.new');
  });
  protected readonly automatic = computed(() => !!this.currentLocation() && AUTOMATIC.includes(this.currentLocation()!.kind));
  protected readonly branchOptions = computed(() => this.branches.activeBranches().map((b) => ({ value: b.id, label: this.i18n.name(b), hint: b.code })));
  protected readonly stepOptions = computed(() => [1, 2, 3].map((value) => ({ value, label: this.i18n.t('inventory.warehouses.steps', { count: value }) })));
  protected readonly policies = computed(() => [
    { value: null as IssuePolicy | null, label: this.i18n.t('inventory.policies.default') },
    ...(['Fefo', 'Fifo'] as const).map((value) => ({ value: value as IssuePolicy | null, label: this.i18n.t(`inventory.policies.${value}`) })),
  ]);
  protected readonly negatives = computed(() => (['company', 'allow', 'refuse'] as const).map((value) => ({ value, label: this.i18n.t(`inventory.warehouses.negatives.${value}`) })));
  protected readonly kinds = computed(() => (['Bin', 'SalesRepCustody'] as const).map((value) => ({ value, label: this.i18n.t(`pickers.locationKind.${value}`) })));
  protected readonly locations = computed(() => this.warehouse()?.locations ?? []);
  protected readonly locationColumns = computed<GridColumn<LocationInfo>[]>(() => [
    { field: 'code', headerKey: 'inventory.fields.code', ltr: true, sortable: true, filter: 'text', mobile: 'title', width: '130px' },
    { field: 'nameAr', headerKey: 'inventory.fields.name', value: (l) => this.i18n.name(l), sortable: true, filter: 'text', mobile: 'subtitle' },
    { field: 'kind', headerKey: 'inventory.fields.locationKind', value: (l) => this.i18n.t(`pickers.locationKind.${l.kind}`), groupable: true, sortable: true, mobile: 'meta' },
    { field: 'aisle', headerKey: 'inventory.warehouses.aisle', ltr: true, sortable: true, groupable: true },
    { field: 'rack', headerKey: 'inventory.warehouses.rack', ltr: true, sortable: true },
    { field: 'bin', headerKey: 'inventory.warehouses.bin', ltr: true, sortable: true },
    { field: 'isActive', headerKey: 'common.status', type: 'custom', mobile: 'status', width: '110px' },
  ]);

  constructor() {
    warnBeforeUnload(() => this.hasUnsavedChanges());
  }

  ngOnInit(): void {
    void this.load();
  }

  hasUnsavedChanges = (): boolean => this.canEdit() && this.dirty.count() > 0;

  protected async load(): Promise<void> {
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      if (!this.isNew()) this.apply(await this.api.warehouse(this.id()!));
      else this.form.reset({ branchId: this.branches.branch()?.id ?? null, receiptSteps: 1, deliverySteps: 1, negative: 'company', isActive: true });
      if (!this.canEdit()) this.form.disable();
      this.dirty.markPristine();
      this.loaded.set(true);
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private apply(w: WarehouseDto): void {
    this.warehouse.set(w);
    this.form.reset({
      code: w.code,
      nameAr: w.nameAr,
      nameEn: w.nameEn,
      branchId: w.branchId,
      address: w.address ?? '',
      notes: w.notes ?? '',
      usesBins: w.usesBins,
      isActive: w.isActive,
      receiptSteps: w.receiptSteps,
      deliverySteps: w.deliverySteps,
      transitTransfers: w.transitTransfers,
      issuePolicy: w.issuePolicy,
      negative: negativeOf(w.allowNegativeStock),
    });
    this.dirty.markPristine();
  }

  protected discard(): void {
    const w = this.warehouse();
    if (w) this.apply(w);
    else void this.router.navigateByUrl('/inventory/settings/warehouses');
  }

  private changed(): void {
    this.lookups.invalidate('warehouses');
    void this.names.loadWarehouses();
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    if (this.form.invalid || !(this.fields()?.validate() ?? true)) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      return;
    }
    const v = this.form.getRawValue();
    const body = {
      code: v.code.trim() || null,
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim() || null,
      branchId: v.branchId ?? '',
      address: v.address.trim() || null,
      notes: v.notes.trim() || null,
      usesBins: v.usesBins,
      isActive: v.isActive,
      receiptSteps: v.receiptSteps,
      deliverySteps: v.deliverySteps,
      transitTransfers: v.transitTransfers,
      issuePolicy: v.issuePolicy,
      allowNegativeStock: negativeValue(v.negative),
      rowVersion: this.warehouse()?.rowVersion ?? null,
    };
    this.status.set('loading');
    try {
      const saved = this.isNew() ? await this.api.createWarehouse(body) : await this.api.updateWarehouse(this.id()!, body);
      await this.fields()?.save(saved.id);
      this.changed();
      this.status.set('success');
      setTimeout(() => this.status.set('idle'), 1200);
      if (this.isNew()) {
        this.dirty.markPristine();
        this.notify.success('inventory.warehouses.created', { code: saved.code });
        await this.router.navigate(['/inventory/settings/warehouses', saved.id], { replaceUrl: true });
        this.apply(saved);
      } else {
        this.apply(saved);
        this.notify.success('inventory.warehouses.saved', { code: saved.code });
      }
    } catch (failure) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      if (ApiError.from(failure).code === 'CONCURRENCY_CONFLICT') this.conflict.set(true);
      if (!applyServerErrors(this.form, failure)) this.saveError.set(this.errors.describe(failure));
    }
  }

  protected async remove(): Promise<void> {
    const w = this.warehouse();
    if (!w || !(await this.confirm.ask({ titleKey: 'inventory.warehouses.deleteTitle', messageKey: 'inventory.warehouses.deleteMessage', params: { code: w.code }, acceptKey: 'common.delete', danger: true }))) return;
    try {
      await this.api.deleteWarehouse(w.id);
      this.changed();
      this.dirty.markPristine();
      this.notify.success('inventory.warehouses.deleted', { code: w.code });
      await this.router.navigateByUrl('/inventory/settings/warehouses');
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  // ---- Locations -----------------------------------------------------------------------------

  protected readonly locationActions = (l: LocationInfo): MenuItem[] => {
    const items: MenuItem[] = [{ label: this.i18n.t('common.edit'), icon: 'pencil', command: () => this.openLocation(l) }];
    if (!AUTOMATIC.includes(l.kind)) items.push({ label: this.i18n.t('common.delete'), icon: 'trash', danger: true, command: () => void this.removeLocation(l) });
    return items;
  };

  protected openLocation(l: LocationInfo | null): void {
    this.currentLocation.set(l);
    this.locationError.set(null);
    this.locationForm.reset({ code: l?.code ?? '', nameAr: l?.nameAr ?? '', nameEn: l?.nameEn ?? '', kind: l && (l.kind === 'Bin' || l.kind === 'SalesRepCustody') ? l.kind : 'Bin', aisle: l?.aisle ?? '', rack: l?.rack ?? '', bin: l?.bin ?? '', isActive: l?.isActive ?? true });
    this.locating.set(true);
  }

  protected async saveLocation(): Promise<void> {
    const w = this.warehouse();
    if (!w || this.locationForm.invalid) {
      this.locationForm.markAllAsTouched();
      return;
    }
    const v = this.locationForm.getRawValue();
    const current = this.currentLocation();
    const body = { code: v.code.trim(), nameAr: v.nameAr.trim(), nameEn: v.nameEn.trim() || null, kind: current && this.automatic() ? current.kind : v.kind, aisle: v.aisle.trim() || null, rack: v.rack.trim() || null, bin: v.bin.trim() || null, isActive: current && this.automatic() ? true : v.isActive };
    this.savingLocation.set(true);
    this.locationError.set(null);
    try {
      if (current) await this.api.updateLocation(current.id, body);
      else await this.api.addLocation(w.id, body);
      this.locating.set(false);
      this.warehouse.set(await this.api.warehouse(w.id));
      this.changed();
      this.notify.success('inventory.warehouses.locationSaved', { code: body.code });
    } catch (failure) {
      if (!applyServerErrors(this.locationForm, failure)) this.locationError.set(this.errors.describe(failure));
    } finally {
      this.savingLocation.set(false);
    }
  }

  private async removeLocation(l: LocationInfo): Promise<void> {
    if (!(await this.confirm.ask({ titleKey: 'inventory.warehouses.deleteLocationTitle', messageKey: 'inventory.warehouses.deleteLocationMessage', params: { code: l.code }, acceptKey: 'common.delete', danger: true }))) return;
    try {
      await this.api.deleteLocation(l.id);
      this.warehouse.set(await this.api.warehouse(this.warehouse()!.id));
      this.changed();
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
