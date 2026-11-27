import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ApiError } from '../../../core/api/api-error';
import { TaxApi } from '../../../core/api/api-tax';
import type { UnitCodeDto, UnitDto } from '../../../core/api/api-tax.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { MkButton } from '../../../shared/ui/button';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { MenuItem } from '../../../shared/ui/menu';
import type { SelectOption } from '../../../shared/ui/options';
import { Page } from '../../../shared/ui/page';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { MkSelect } from '../../../shared/ui/select';
import { CompanyScope } from '../../accounting/common/company-scope';
import { exportRows } from '../../accounting/common/grid-file';
import { TAX, TAX_MODULE } from '../tax.access';

/**
 * Unit codes (P8): each unit of measure and the code the tax authority knows it by (ETA unit types;
 * UN/ECE Rec 20 for ZATCA). Units of the inventory that have none are listed with a one-click add.
 */
@Component({
  selector: 'mk-unit-codes-page',
  imports: [ReactiveFormsModule, TranslatePipe, NamePipe, CanDirective, DataGrid, Field, Icon, MkButton, MkDialog, MkDialogFooter, MkInput, MkRadioGroup, MkSelect, Page],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'tax.units.title' | t" [subtitle]="'tax.units.hint' | t" width="wide">
      <ng-container mkActions>
        <mk-radio-group appearance="segmented" [options]="countryOptions()" [value]="country()" (valueChange)="country.set($any($event))" [ariaLabel]="'tax.codes.country' | t" />
        <button *mkCan="perm(R.setup, 'create'); module: M" type="button" mkButton="filled" (click)="edit(null)"><mk-icon name="plus" />{{ 'tax.units.new' | t }}</button>
      </ng-container>

      @if (unmapped().length) {
        <section class="missing" role="status">
          <h2><mk-icon name="exclamation-triangle" [size]="20" />{{ 'tax.units.missingTitle' | t: { count: unmapped().length } }}</h2>
          <p>{{ 'tax.units.missingText' | t }}</p>
          <ul>
            @for (unit of unmapped(); track unit.id) {
              <li>
                <bdi dir="ltr" class="code">{{ unit.code }}</bdi> <span>{{ unit | mkName }}</span>
                @if (canCreate()) {
                  <button type="button" mkButton="tonal" size="sm" (click)="edit(null, unit)">{{ 'tax.units.map' | t }}</button>
                }
              </li>
            }
          </ul>
        </section>
      }

      <mk-data-grid
        gridId="tax.unitCodes"
        [rows]="codes()"
        [columns]="columns"
        [loading]="loading()"
        [error]="error()"
        [clickable]="canEdit()"
        [rowActions]="canEdit() ? actions : null"
        [exporter]="exporter"
        [emptyTitle]="'tax.units.emptyTitle' | t"
        [emptyActionLabel]="canCreate() ? ('tax.units.new' | t) : null"
        (emptyAction)="edit(null)"
        (retry)="load()"
        (rowClick)="edit($event)"
      />
    </mk-page>

    <mk-dialog [(visible)]="editing" [header]="(current() ? 'tax.units.editTitle' : 'tax.units.new') | t" width="30rem">
      <form id="unit-code" class="dialog" [formGroup]="form" (ngSubmit)="save()" novalidate>
        <mk-field for="uc-country" [label]="'tax.codes.country' | t" [control]="form.controls.country" required><mk-select inputId="uc-country" formControlName="country" [options]="countryOptions()" /></mk-field>
        <mk-field for="uc-unit" [label]="'tax.units.unit' | t" [hint]="'tax.units.unitHint' | t" [control]="form.controls.unitCode" required><input mkInput id="uc-unit" formControlName="unitCode" dir="ltr" autocapitalize="characters" /></mk-field>
        <mk-field for="uc-authority" [label]="'tax.units.authorityCode' | t" [hint]="(form.controls.country.value === 'SA' ? 'tax.units.authoritySa' : 'tax.units.authorityEg') | t" [control]="form.controls.authorityCode" required><input mkInput id="uc-authority" formControlName="authorityCode" dir="ltr" /></mk-field>
        <mk-field for="uc-ar" [label]="'org.nameAr' | t" [control]="form.controls.nameAr" required><input mkInput id="uc-ar" formControlName="nameAr" dir="rtl" lang="ar" /></mk-field>
        <mk-field for="uc-en" [label]="'org.nameEn' | t" [control]="form.controls.nameEn"><input mkInput id="uc-en" formControlName="nameEn" dir="ltr" lang="en" /></mk-field>
        @if (dialogError(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="editing.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="unit-code" mkButton="filled" [loading]="busy()">{{ 'common.save' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .missing { margin-block-end: 16px; padding: 16px 20px; border-radius: var(--mk-card-radius); background: var(--mk-tertiary-container); color: var(--mk-on-tertiary-container); }
    .missing h2 { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-s); }
    .missing p { margin: 6px 0 10px; font: var(--mk-body-m); }
    .missing ul { display: flex; flex-wrap: wrap; gap: 8px 20px; margin: 0; padding: 0; list-style: none; }
    .missing li { display: inline-flex; align-items: center; gap: 8px; }
    .code { font-weight: 600; }
    .dialog { display: grid; gap: 14px; }
    .error { margin: 0; color: var(--mk-error); }
  `,
})
export class UnitCodesPage {
  private readonly api = inject(TaxApi);
  private readonly session = inject(SessionService);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly scope = inject(CompanyScope);
  private readonly fb = inject(FormBuilder);

  protected readonly perm = perm;
  protected readonly R = TAX;
  protected readonly M = TAX_MODULE;
  protected readonly canCreate = computed(() => this.session.can(perm(TAX.setup, 'create'), TAX_MODULE));
  protected readonly canEdit = computed(() => this.session.can(perm(TAX.setup, 'edit'), TAX_MODULE));
  private readonly canUnits = computed(() => this.session.can('inv.units.view', 'inventory'));

  protected readonly country = signal(this.scope.country());
  protected readonly codes = signal<UnitCodeDto[]>([]);
  private readonly units = signal<UnitDto[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly unmapped = computed(() => this.units().filter((u) => u.isActive && !this.codes().some((c) => c.unitCode === u.code.toUpperCase())));

  protected readonly countryOptions = computed<SelectOption<string>[]>(() => [
    { value: 'EG', label: this.i18n.t('countries.EG') },
    { value: 'SA', label: this.i18n.t('countries.SA') },
  ]);
  protected readonly columns: GridColumn<UnitCodeDto>[] = [
    { field: 'unitCode', headerKey: 'tax.units.unit', ltr: true, width: '140px', mobile: 'title' },
    { field: 'authorityCode', headerKey: 'tax.units.authorityCode', ltr: true, width: '160px', mobile: 'meta' },
    { field: 'nameAr', headerKey: 'org.nameAr', mobile: 'subtitle' },
    { field: 'nameEn', headerKey: 'org.nameEn' },
  ];
  protected readonly exporter = exportRows<UnitCodeDto>('unit-codes', 'tax.units.title');

  protected readonly editing = signal(false);
  protected readonly current = signal<UnitCodeDto | null>(null);
  protected readonly busy = signal(false);
  protected readonly dialogError = signal<string | null>(null);
  protected readonly form = this.fb.nonNullable.group({
    country: ['EG', Validators.required],
    unitCode: ['', [Validators.required, Validators.maxLength(20)]],
    authorityCode: ['', [Validators.required, Validators.maxLength(20)]],
    nameAr: ['', [Validators.required, Validators.maxLength(100)]],
    nameEn: [''],
  });

  constructor() {
    effect(() => {
      this.country();
      untracked(() => void this.load());
    });
  }

  protected async load(): Promise<void> {
    const country = this.country();
    this.loading.set(true);
    this.error.set(null);
    try {
      const [codes, units] = await Promise.all([this.api.unitCodes(country), this.canUnits() ? this.api.units(country).catch(() => [] as UnitDto[]) : Promise.resolve([] as UnitDto[])]);
      if (country !== this.country()) return;
      this.codes.set(codes);
      this.units.set(units);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected readonly actions = (row: UnitCodeDto): MenuItem[] => [
    { label: this.i18n.t('common.edit'), icon: 'pencil', command: () => this.edit(row) },
    { label: this.i18n.t('common.delete'), icon: 'trash', danger: true, command: () => void this.remove(row) },
  ];

  protected edit(code: UnitCodeDto | null, unit: UnitDto | null = null): void {
    this.current.set(code);
    this.dialogError.set(null);
    this.form.reset({
      country: code?.country ?? this.country(),
      unitCode: code?.unitCode ?? unit?.code.toUpperCase() ?? '',
      authorityCode: code?.authorityCode ?? '',
      nameAr: code?.nameAr ?? unit?.nameAr ?? '',
      nameEn: code?.nameEn ?? unit?.nameEn ?? '',
    });
    this.editing.set(true);
  }

  protected async save(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    const body = { country: v.country, unitCode: v.unitCode.trim().toUpperCase(), authorityCode: v.authorityCode.trim(), nameAr: v.nameAr.trim(), nameEn: v.nameEn.trim() || null };
    this.busy.set(true);
    this.dialogError.set(null);
    try {
      const current = this.current();
      if (current) await this.api.updateUnitCode(current.id, body);
      else await this.api.createUnitCode(body);
      this.editing.set(false);
      this.notify.success('tax.units.saved', { code: body.unitCode });
      await this.load();
    } catch (error) {
      const failure = ApiError.from(error);
      if (failure.code === 'DUPLICATE_CODE') this.form.controls.unitCode.setErrors({ server: 'DUPLICATE_CODE' });
      else if (!applyServerErrors(this.form, failure)) this.dialogError.set(this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }

  private async remove(code: UnitCodeDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'tax.units.deleteTitle', messageKey: 'tax.units.deleteText', params: { code: code.unitCode }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.deleteUnitCode(code.id);
      this.notify.success('tax.units.deleted', { code: code.unitCode });
      await this.load();
    } catch (error) {
      this.notify.error(error);
    }
  }
}
