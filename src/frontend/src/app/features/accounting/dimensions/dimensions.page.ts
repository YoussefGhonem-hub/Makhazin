import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { AccountingApi } from '../../../core/api/api-accounting';
import type { DimensionDto, DimensionKind, DimensionValueDto } from '../../../core/api/api-accounting.types';
import { ApiError } from '../../../core/api/api-error';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DigitsPipe, NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { Lookups } from '../../../shared/lookups/lookups';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { MenuItem } from '../../../shared/ui/menu';
import type { SelectOption } from '../../../shared/ui/options';
import { Page } from '../../../shared/ui/page';
import { MkSelect } from '../../../shared/ui/select';
import { Skeleton } from '../../../shared/ui/skeleton';
import { MkSwitch } from '../../../shared/ui/switch';
import { MK_TABS } from '../../../shared/ui/tabs';
import { StateSwitcher, StateTemplate } from '../../../shared/ui/state-switcher';
import { loadable } from '../../../shared/util/loadable';
import { ACCOUNTING, ACCOUNTING_MODULE } from '../accounting.access';
import { CompanyScope } from '../common/company-scope';
import { exportRows } from '../common/grid-file';
import { DimensionRow, dimensionRows, possibleValueParents } from './dimension-tree';

/**
 * Dimensions (P5, SPEC §8.1): cost centers, projects and sales reps on journal lines, next to the
 * branch. Each kind has its names (a tenant can call them otherwise), a switch, and its values as a tree;
 * values another module keeps (sales reps, projects) only change there.
 */
@Component({
  selector: 'mk-dimensions-page',
  imports: [ReactiveFormsModule, TranslatePipe, NamePipe, DigitsPipe, CanDirective, DataGrid, GridCell, Badge, Field, Icon, MkButton, MkDialog, MkDialogFooter, MkInput, MkSelect, MkSwitch, MK_TABS, Page, Skeleton, StateSwitcher, StateTemplate],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'accounting.dimensions.title' | t" [subtitle]="'accounting.dimensions.hint' | t" width="wide">
      <mk-state-switcher [state]="dimensions.state()" [errorMessage]="dimensions.error()" (retry)="dimensions.load()">
        <ng-template mkState="loading"><mk-skeleton height="320px" radius="18px" /></ng-template>
        <ng-template mkState="content">
          <mk-tabs [value]="kind()" (valueChange)="kind.set($any($event))">
            <mk-tab-list [ariaLabel]="'accounting.dimensions.title' | t">
              @for (dimension of dimensions.value(); track dimension.kind) {
                <mk-tab [value]="dimension.kind">{{ dimension | mkName }}</mk-tab>
              }
            </mk-tab-list>
            @for (dimension of dimensions.value(); track dimension.kind) {
              <mk-tab-panel [value]="dimension.kind">
                <div class="about mk-panel">
                  <div class="about-text">
                    <h2>{{ dimension | mkName }} <mk-badge [tone]="dimension.isActive ? 'success' : 'neutral'">{{ (dimension.isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge></h2>
                    <p>{{ 'accounting.dimensions.about.' + dimension.kind | t }}</p>
                  </div>
                  <button *mkCan="perm(R.dimensions, 'edit'); module: M" type="button" mkButton="outlined" size="sm" (click)="editKind(dimension)"><mk-icon name="pencil" />{{ 'accounting.dimensions.rename' | t }}</button>
                </div>
                <mk-data-grid
                  [gridId]="'gl.dimensions.' + dimension.kind"
                  [rows]="rows()"
                  [columns]="columns()"
                  [loading]="loading()"
                  [error]="error()"
                  [clickable]="canEdit()"
                  [rowActions]="canEdit() ? actions : null"
                  [exporter]="exporter"
                  [emptyTitle]="'accounting.dimensions.emptyTitle' | t"
                  [emptyMessage]="'accounting.dimensions.emptyText' | t"
                  [emptyActionLabel]="canCreate() ? ('accounting.dimensions.new' | t) : null"
                  (emptyAction)="edit(null)"
                  (retry)="loadValues()"
                  (rowClick)="edit($event)"
                >
                  <button mkGridActions *mkCan="perm(R.dimensions, 'create'); module: M" type="button" mkButton="tonal" size="sm" (click)="edit(null)"><mk-icon name="plus" />{{ 'accounting.dimensions.new' | t }}</button>
                  <ng-template mkCell="code" let-row><bdi dir="ltr">{{ $any(row).code | mkDigits }}</bdi></ng-template>
                  <ng-template mkCell="name" let-row><span class="indent" [style.padding-inline-start.px]="$any(row).depth * 20" dir="auto">{{ row | mkName }}</span></ng-template>
                  <ng-template mkCell="isActive" let-row>
                    @if ($any(row).externalId) {
                      <mk-badge tone="info">{{ 'accounting.dimensions.external' | t }}</mk-badge>
                    }
                    <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
                  </ng-template>
                </mk-data-grid>
              </mk-tab-panel>
            }
          </mk-tabs>
        </ng-template>
      </mk-state-switcher>
    </mk-page>

    <mk-dialog [(visible)]="editing" [header]="(current() ? 'accounting.dimensions.editTitle' : 'accounting.dimensions.new') | t" width="32rem">
      <form id="dimension-value" class="dialog" [formGroup]="form" (ngSubmit)="save()" novalidate>
        @if (current()?.externalId) {
          <p class="text"><mk-icon name="info-circle" [size]="16" />{{ 'accounting.dimensions.externalText' | t }}</p>
        }
        <mk-field for="dv-code" [label]="'accounting.dimensions.code' | t" [control]="form.controls.code" required><input mkInput id="dv-code" formControlName="code" dir="ltr" autocomplete="off" /></mk-field>
        <mk-field for="dv-ar" [label]="'org.nameAr' | t" [control]="form.controls.nameAr" required><input mkInput id="dv-ar" formControlName="nameAr" dir="rtl" lang="ar" /></mk-field>
        <mk-field for="dv-en" [label]="'org.nameEn' | t" [control]="form.controls.nameEn" required><input mkInput id="dv-en" formControlName="nameEn" dir="ltr" lang="en" /></mk-field>
        <mk-field for="dv-parent" [label]="'accounting.dimensions.parent' | t" [control]="form.controls.parentId"><mk-select inputId="dv-parent" formControlName="parentId" filter [options]="parentOptions()" /></mk-field>
        @if (companyOptions().length > 2) {
          <mk-field for="dv-company" [label]="'report.company' | t" [hint]="'accounting.dimensions.companyHint' | t" [control]="form.controls.companyId"><mk-select inputId="dv-company" formControlName="companyId" [options]="companyOptions()" /></mk-field>
        }
        <mk-field for="dv-active" [label]="'common.status' | t"><label class="mk-check-row"><mk-switch inputId="dv-active" formControlName="isActive" />{{ (form.controls.isActive.value ? 'common.active' : 'common.inactive') | t }}</label></mk-field>
        @if (dialogError(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="editing.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="dimension-value" mkButton="filled" [loading]="busy()">{{ 'common.save' | t }}</button>
      </ng-container>
    </mk-dialog>

    <mk-dialog [visible]="kindEditing() !== null" (visibleChange)="!$event && kindEditing.set(null)" [header]="'accounting.dimensions.rename' | t" width="28rem">
      <form id="dimension-kind" class="dialog" [formGroup]="kindForm" (ngSubmit)="saveKind()" novalidate>
        <mk-field for="dk-ar" [label]="'org.nameAr' | t" [control]="kindForm.controls.nameAr" required><input mkInput id="dk-ar" formControlName="nameAr" dir="rtl" lang="ar" /></mk-field>
        <mk-field for="dk-en" [label]="'org.nameEn' | t" [control]="kindForm.controls.nameEn" required><input mkInput id="dk-en" formControlName="nameEn" dir="ltr" lang="en" /></mk-field>
        <mk-field for="dk-active" [label]="'common.status' | t"><label class="mk-check-row"><mk-switch inputId="dk-active" formControlName="isActive" />{{ (kindForm.controls.isActive.value ? 'common.active' : 'common.inactive') | t }}</label></mk-field>
        @if (dialogError(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="kindEditing.set(null)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="dimension-kind" mkButton="filled" [loading]="busy()">{{ 'common.save' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    mk-tab-panel { padding-block-start: 16px; }
    .about { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-block-end: 12px; padding: 14px 16px; }
    .about-text { flex: 1 1 260px; }
    h2 { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-s); }
    p { margin: 4px 0 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .dialog { display: grid; gap: 14px; }
    .text { display: flex; gap: 8px; margin: 0; }
    .error { margin: 0; color: var(--mk-error); }
  `,
})
export class DimensionsPage {
  private readonly api = inject(AccountingApi);
  private readonly lookups = inject(Lookups);
  private readonly session = inject(SessionService);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly scope = inject(CompanyScope);
  private readonly fb = inject(FormBuilder);

  protected readonly perm = perm;
  protected readonly R = ACCOUNTING;
  protected readonly M = ACCOUNTING_MODULE;
  protected readonly canCreate = computed(() => this.session.can(perm(ACCOUNTING.dimensions, 'create'), ACCOUNTING_MODULE));
  protected readonly canEdit = computed(() => this.session.can(perm(ACCOUNTING.dimensions, 'edit'), ACCOUNTING_MODULE));

  protected readonly dimensions = loadable(() => this.api.dimensions());
  protected readonly kind = signal<DimensionKind>('CostCenter');
  private readonly values = signal<DimensionValueDto[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly rows = computed<DimensionRow[]>(() => dimensionRows(this.values()));

  protected readonly columns = computed<GridColumn<DimensionRow>[]>(() => [
    { field: 'code', headerKey: 'accounting.dimensions.code', type: 'custom', sortable: false, width: '140px', value: (v) => v.code, mobile: 'meta' },
    { field: 'name', headerKey: 'accounting.dimensions.name', type: 'custom', sortable: false, value: (v) => `${v.nameAr} ${v.nameEn}`, mobile: 'title' },
    { field: 'companyId', headerKey: 'report.company', sortable: false, value: (v) => (v.companyId ? this.i18n.name(this.scope.companies().find((c) => c.id === v.companyId)) : this.i18n.t('accounting.dimensions.allCompanies')), hidden: this.scope.companies().length < 2 },
    { field: 'isActive', headerKey: 'common.status', type: 'custom', sortable: false, width: '200px', value: (v) => v.isActive, mobile: 'status' },
  ]);
  protected readonly exporter = exportRows<DimensionRow>('dimension-values', 'accounting.dimensions.title');

  protected readonly editing = signal(false);
  protected readonly current = signal<DimensionValueDto | null>(null);
  protected readonly busy = signal(false);
  protected readonly dialogError = signal<string | null>(null);
  protected readonly form = this.fb.nonNullable.group({
    code: ['', [Validators.required, Validators.maxLength(30)]],
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', [Validators.required, Validators.maxLength(200)]],
    parentId: [null as string | null],
    companyId: [null as string | null],
    isActive: [true],
  });
  protected readonly kindEditing = signal<DimensionDto | null>(null);
  protected readonly kindForm = this.fb.nonNullable.group({
    nameAr: ['', [Validators.required, Validators.maxLength(100)]],
    nameEn: ['', [Validators.required, Validators.maxLength(100)]],
    isActive: [true],
  });

  protected readonly parentOptions = computed<SelectOption<string | null>[]>(() => [
    { value: null, label: this.i18n.t('accounting.dimensions.noParent') },
    ...possibleValueParents(this.values(), this.current()?.id ?? null).map((v) => ({ value: v.id, label: this.i18n.name(v), hint: v.code })),
  ]);
  protected readonly companyOptions = computed<SelectOption<string | null>[]>(() => [{ value: null, label: this.i18n.t('accounting.dimensions.allCompanies') }, ...this.scope.companies().map((c) => ({ value: c.id, label: this.i18n.name(c), hint: c.code }))]);

  constructor() {
    void this.dimensions.load();
    effect(() => {
      this.kind();
      untracked(() => void this.loadValues());
    });
  }

  protected async loadValues(): Promise<void> {
    const kind = this.kind();
    this.loading.set(true);
    this.error.set(null);
    this.values.set([]);
    try {
      const values = await this.api.dimensionValues(kind);
      if (kind === this.kind()) this.values.set(values);
    } catch (failure) {
      if (kind === this.kind()) this.error.set(this.errors.describe(failure));
    } finally {
      if (kind === this.kind()) this.loading.set(false);
    }
  }

  protected readonly actions = (row: DimensionRow): MenuItem[] => [
    { label: this.i18n.t('common.edit'), icon: 'pencil', command: () => this.edit(row) },
    { separator: true },
    { label: this.i18n.t('common.delete'), icon: 'trash', danger: true, disabled: !!row.externalId, command: () => void this.remove(row) },
  ];

  protected edit(value: DimensionValueDto | null): void {
    this.current.set(value);
    this.dialogError.set(null);
    this.form.reset({ code: value?.code ?? '', nameAr: value?.nameAr ?? '', nameEn: value?.nameEn ?? '', parentId: value?.parentId ?? null, companyId: value?.companyId ?? null, isActive: value?.isActive ?? true });
    this.editing.set(true);
  }

  protected async save(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    const current = this.current();
    const body = { code: v.code.trim(), nameAr: v.nameAr.trim(), nameEn: v.nameEn.trim(), parentId: v.parentId, companyId: v.companyId, isActive: v.isActive, rowVersion: current?.rowVersion ?? null };
    this.busy.set(true);
    this.dialogError.set(null);
    try {
      if (current) await this.api.updateDimensionValue(current.id, body);
      else await this.api.createDimensionValue(this.kind(), body);
      this.lookups.invalidate('dimensions');
      this.editing.set(false);
      this.notify.success('accounting.dimensions.saved', { name: this.i18n.name(body) });
      await this.loadValues();
    } catch (error) {
      const failure = ApiError.from(error);
      if (failure.code === 'DUPLICATE_CODE') this.form.controls.code.setErrors({ server: 'DUPLICATE_CODE' });
      else if (!applyServerErrors(this.form, failure)) this.dialogError.set(this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }

  private async remove(value: DimensionValueDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'accounting.dimensions.deleteTitle', messageKey: 'accounting.dimensions.deleteText', params: { name: this.i18n.name(value) }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.deleteDimensionValue(value.id);
      this.lookups.invalidate('dimensions');
      this.notify.success('accounting.dimensions.deleted', { name: this.i18n.name(value) });
      await this.loadValues();
    } catch (error) {
      this.notify.error(error);
    }
  }

  protected editKind(dimension: DimensionDto): void {
    this.dialogError.set(null);
    this.kindForm.reset({ nameAr: dimension.nameAr, nameEn: dimension.nameEn, isActive: dimension.isActive });
    this.kindEditing.set(dimension);
  }

  protected async saveKind(): Promise<void> {
    const dimension = this.kindEditing();
    if (!dimension || this.kindForm.invalid) {
      this.kindForm.markAllAsTouched();
      return;
    }
    const v = this.kindForm.getRawValue();
    this.busy.set(true);
    this.dialogError.set(null);
    try {
      await this.api.updateDimension(dimension.kind, { nameAr: v.nameAr.trim(), nameEn: v.nameEn.trim(), isActive: v.isActive });
      this.kindEditing.set(null);
      this.notify.success('accounting.dimensions.saved', { name: this.i18n.name(v) });
      await this.dimensions.load();
    } catch (error) {
      this.dialogError.set(this.errors.describe(error));
    } finally {
      this.busy.set(false);
    }
  }
}
