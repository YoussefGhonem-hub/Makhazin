import { ChangeDetectionStrategy, Component, Injector, OnInit, computed, inject, input, runInInjectionContext, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ApiError } from '../../../core/api/api-error';
import { InventoryApi, MasterKind } from '../../../core/api/api-inventory';
import type { CostingMethod, MasterDto, UnitDto } from '../../../core/api/api-inventory.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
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
import { MkNumberInput } from '../../../shared/ui/number-input';
import { Page } from '../../../shared/ui/page';
import { MkSelect } from '../../../shared/ui/select';
import { SkeletonList } from '../../../shared/ui/skeleton';
import { MkSwitch } from '../../../shared/ui/switch';
import { INVENTORY, INVENTORY_MODULE } from '../inventory.access';
import { InvList, invList } from '../shared/inv-list';
import { categoryOptions, parentChoices } from './category-tree';

export type MasterPageKind = 'units' | MasterKind;

interface MasterRow {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  isActive: boolean;
  parentName?: string | null;
  parentNameEn?: string | null;
  itemCount: number;
}

const RESOURCE: Record<MasterPageKind, string> = { units: INVENTORY.units, categories: INVENTORY.categories, groups: INVENTORY.categories, brands: INVENTORY.categories };

/**
 * The inventory's small catalogues (P9): units of measure with the decimals they are counted in, the category tree, item groups (the
 * posting groups, with their own costing method) and brands. A list with a dialog to add or change one; one in use is deactivated
 * instead of deleted.
 */
@Component({
  selector: 'mk-inv-masters-page',
  imports: [ReactiveFormsModule, TranslatePipe, CanDirective, Page, DataGrid, GridCell, MkDialog, MkDialogFooter, MkButton, MkInput, MkNumberInput, MkSelect, MkSwitch, Field, Badge, Icon, SkeletonList],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'inventory.masters.' + kind() + '.title' | t" [subtitle]="'inventory.masters.' + kind() + '.hint' | t">
      <button *mkCan="resource() + '.create'; module: module" mkActions type="button" mkButton="filled" (click)="openNew()"><mk-icon name="plus" />{{ 'inventory.masters.' + kind() + '.new' | t }}</button>
      @if (list(); as source) {
        <mk-data-grid
          [gridId]="'inv.' + kind()"
          [source]="source"
          [rowActions]="canEdit() ? rowActions : null"
          [emptyTitle]="'inventory.masters.' + kind() + '.empty' | t"
          [emptyActionLabel]="canCreate() ? ('inventory.masters.' + kind() + '.new' | t) : null"
          (emptyAction)="openNew()"
          (rowClick)="edit($event)"
        >
          <ng-template mkCell="isActive" let-row>
            <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
          </ng-template>
        </mk-data-grid>
      } @else {
        <mk-skeleton-list [count]="6" />
      }
    </mk-page>

    <mk-dialog [(visible)]="editing" [header]="(current() ? 'inventory.masters.' + kind() + '.edit' : 'inventory.masters.' + kind() + '.new') | t" width="32rem" [dismissable]="!saving()">
      <form id="mk-inv-master" class="form" [formGroup]="form" (ngSubmit)="save()" novalidate>
        <div class="two">
          <mk-field for="m-code" [label]="'inventory.fields.code' | t" [hint]="kind() === 'units' && current() ? ('inventory.masters.units.codeHint' | t) : null" [control]="form.controls.code" required>
            <input mkInput id="m-code" formControlName="code" dir="ltr" autocomplete="off" spellcheck="false" />
          </mk-field>
          <mk-field for="m-ar" [label]="'inventory.fields.nameAr' | t" [control]="form.controls.nameAr" required>
            <input mkInput id="m-ar" formControlName="nameAr" dir="rtl" lang="ar" />
          </mk-field>
          <mk-field for="m-en" [label]="'inventory.fields.nameEn' | t" [control]="form.controls.nameEn">
            <input mkInput id="m-en" formControlName="nameEn" dir="ltr" lang="en" />
          </mk-field>
          @switch (kind()) {
            @case ('units') {
              <mk-field for="m-decimals" [label]="'inventory.masters.units.decimals' | t" [hint]="'inventory.masters.units.decimalsHint' | t" [control]="form.controls.decimals">
                <mk-number-input inputId="m-decimals" formControlName="decimals" [min]="0" [max]="6" showButtons />
              </mk-field>
              <mk-switch class="wide" formControlName="isWeight" [label]="'inventory.masters.units.isWeight' | t" />
              @if (form.controls.isWeight.value) {
                <mk-field for="m-kg" [label]="'inventory.masters.units.perKilogram' | t" [hint]="'inventory.masters.units.perKilogramHint' | t" [control]="form.controls.perKilogram">
                  <mk-number-input inputId="m-kg" formControlName="perKilogram" [min]="0" [fractionDigits]="6" />
                </mk-field>
              }
            }
            @case ('categories') {
              <mk-field for="m-parent" [label]="'inventory.masters.categories.parent' | t" [control]="form.controls.parentId">
                <mk-select inputId="m-parent" formControlName="parentId" [options]="parents()" filter clearable />
              </mk-field>
            }
            @case ('groups') {
              <mk-field for="m-costing" [label]="'inventory.masters.groups.costing' | t" [hint]="'inventory.masters.groups.costingHint' | t" [control]="form.controls.costingMethod">
                <mk-select inputId="m-costing" formControlName="costingMethod" [options]="methods()" />
              </mk-field>
            }
          }
          <mk-switch class="wide" formControlName="isActive" [label]="'common.active' | t" />
        </div>
        @if (error()) {
          <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="editing.set(false)">{{ 'common.cancel' | t }}</button>
        @if (canSave()) {
          <button type="submit" form="mk-inv-master" mkButton="filled" [loading]="saving()">{{ (current() ? 'common.save' : 'common.create') | t }}</button>
        }
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .two { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr)); }
    .two .wide { grid-column: 1 / -1; }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class MastersPage implements OnInit {
  private readonly api = inject(InventoryApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  private readonly lookups = inject(Lookups);
  private readonly injector = inject(Injector);

  readonly kind = input.required<MasterPageKind>();
  protected readonly module = INVENTORY_MODULE;
  protected readonly list = signal<InvList<MasterRow> | null>(null);
  protected readonly records = signal<(MasterDto | UnitDto)[]>([]);
  protected readonly editing = signal(false);
  protected readonly current = signal<MasterDto | UnitDto | null>(null);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly resource = computed(() => RESOURCE[this.kind()]);
  protected readonly canCreate = computed(() => this.session.can(`${this.resource()}.create`, INVENTORY_MODULE));
  protected readonly canEdit = computed(() => this.session.can(`${this.resource()}.edit`, INVENTORY_MODULE));
  protected readonly canSave = computed(() => (this.current() ? this.canEdit() : this.canCreate()));

  protected readonly form = inject(FormBuilder).nonNullable.group({
    code: ['', [Validators.required, Validators.maxLength(30)]],
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', Validators.maxLength(200)],
    isActive: [true],
    decimals: [0 as number | null],
    isWeight: [false],
    perKilogram: [1 as number | null],
    parentId: [null as string | null],
    costingMethod: [null as CostingMethod | null],
  });

  protected readonly parents = computed(() => categoryOptions(parentChoices(this.records() as MasterDto[], this.current()?.id ?? null), (c) => this.i18n.name(c)));
  protected readonly methods = computed(() => [
    { value: null as CostingMethod | null, label: this.i18n.t('inventory.masters.groups.companyMethod') },
    ...(['Average', 'Fifo'] as const).map((value) => ({ value: value as CostingMethod | null, label: this.i18n.t(`inventory.settings.methods.${value}`) })),
  ]);

  ngOnInit(): void {
    const columns: Record<string, Partial<GridColumn<MasterRow>>> = {
      code: { ltr: true, width: '140px', mobile: 'meta' },
      nameAr: { mobile: 'title' },
      nameEn: { mobile: 'subtitle' },
      parentName: { value: (r) => (this.i18n.locale() === 'ar' ? r.parentName : (r.parentNameEn ?? r.parentName)) ?? '' },
      itemCount: { width: '110px', mobile: 'meta' },
      isActive: { type: 'custom', width: '110px', mobile: 'status' },
    };
    const source = runInInjectionContext(this.injector, () => invList<MasterRow>(`inv.${this.kind()}`, { columns }));
    this.list.set(source);
    void source.load();
    void this.loadRecords();
  }

  private async loadRecords(): Promise<void> {
    try {
      this.records.set(this.kind() === 'units' ? await this.api.units() : await this.api.masters(this.kind() as MasterKind));
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  protected readonly rowActions = (row: MasterRow): MenuItem[] => [
    { label: this.i18n.t('common.edit'), icon: 'pencil', command: () => this.edit(row) },
    { separator: true },
    { label: this.i18n.t('common.delete'), icon: 'trash', danger: true, command: () => void this.remove(row) },
  ];

  protected openNew(): void {
    this.current.set(null);
    this.form.reset({ code: '', nameAr: '', nameEn: '', isActive: true, decimals: 0, isWeight: false, perKilogram: 1, parentId: null, costingMethod: null });
    this.form.enable();
    this.error.set(null);
    this.editing.set(true);
  }

  protected edit(row: MasterRow): void {
    const record = this.records().find((r) => r.id === row.id);
    if (!record) return;
    this.current.set(record);
    const unit = record as UnitDto;
    const master = record as MasterDto;
    this.form.reset({
      code: record.code,
      nameAr: record.nameAr,
      nameEn: record.nameEn,
      isActive: record.isActive,
      decimals: unit.decimals ?? 0,
      isWeight: unit.isWeight ?? false,
      perKilogram: unit.perKilogram ?? 1,
      parentId: master.parentId ?? null,
      costingMethod: master.costingMethod ?? null,
    });
    this.form.enable();
    if (!this.canEdit()) this.form.disable();
    this.error.set(null);
    this.editing.set(true);
  }

  protected async save(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    const current = this.current();
    this.saving.set(true);
    this.error.set(null);
    try {
      if (this.kind() === 'units') {
        const body = { code: v.code.trim(), nameAr: v.nameAr.trim(), nameEn: v.nameEn.trim() || null, decimals: v.decimals ?? 0, isWeight: v.isWeight, perKilogram: v.isWeight ? v.perKilogram : null, isActive: v.isActive, rowVersion: current?.rowVersion ?? null };
        if (current) await this.api.updateUnit(current.id, body);
        else await this.api.createUnit(body);
      } else {
        const kind = this.kind() as MasterKind;
        const body = { code: v.code.trim(), nameAr: v.nameAr.trim(), nameEn: v.nameEn.trim() || null, isActive: v.isActive, parentId: kind === 'categories' ? v.parentId : null, costingMethod: kind === 'groups' ? v.costingMethod : null, rowVersion: current?.rowVersion ?? null };
        if (current) await this.api.updateMaster(kind, current.id, body);
        else await this.api.createMaster(kind, body);
      }
      this.notify.success(current ? 'inventory.masters.saved' : 'inventory.masters.created', { code: v.code.trim() });
      this.editing.set(false);
      this.lookups.invalidate('items');
      await Promise.all([this.list()?.reload(), this.loadRecords()]);
    } catch (failure) {
      const error = ApiError.from(failure);
      if (error.code === 'CONCURRENCY_CONFLICT') await this.loadRecords();
      if (!applyServerErrors(this.form, failure)) this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }

  private async remove(row: MasterRow): Promise<void> {
    if (!(await this.confirm.ask({ titleKey: 'inventory.masters.deleteTitle', messageKey: 'inventory.masters.deleteMessage', params: { code: row.code }, acceptKey: 'common.delete', danger: true }))) return;
    try {
      if (this.kind() === 'units') await this.api.deleteUnit(row.id);
      else await this.api.deleteMaster(this.kind() as MasterKind, row.id);
      this.notify.success('inventory.masters.deleted', { code: row.code });
      await Promise.all([this.list()?.reload(), this.loadRecords()]);
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
