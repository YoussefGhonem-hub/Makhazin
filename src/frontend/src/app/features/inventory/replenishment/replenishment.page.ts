import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { ItemDto, ReorderRuleDto } from '../../../core/api/api-inventory.types';
import type { ListFilter } from '../../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import { ItemPicker, PartnerPicker, WarehousePicker } from '../../../shared/pickers';
import { MkButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { Badge, StatusChip } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import type { MenuItem } from '../../../shared/ui/menu';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { Page } from '../../../shared/ui/page';
import { MkSelect } from '../../../shared/ui/select';
import { MkSwitch } from '../../../shared/ui/switch';
import { MK_TABS } from '../../../shared/ui/tabs';
import { INVENTORY_MODULE } from '../inventory.access';
import { eq, invList } from '../shared/inv-list';
import { InvNames } from '../shared/inv-names';
import { itemNameColumn } from '../stock/movement-columns';

interface SuggestionRow {
  id: string;
  ruleId: string;
  warehouseId: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  itemNameEn: string;
  method: 'Transfer' | 'Purchase';
  status: 'Open' | 'Converted' | 'Dismissed';
  suggestedQuantity: number;
}

interface RuleRow {
  id: string;
  warehouseId: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  itemNameEn: string;
  isBelow: boolean;
  isActive: boolean;
}

/** The order quantity a rule suggests for what is available (the server's rule, for the dialog's preview). Pure. */
export function suggestedFor(available: number, rule: { minQuantity: number; maxQuantity: number | null; reorderPoint: number | null; orderMultiple: number | null }): number {
  const point = rule.reorderPoint ?? rule.minQuantity;
  if (available >= point) return 0;
  const target = rule.maxQuantity ?? point;
  let quantity = Math.max(target - available, 0);
  if (rule.orderMultiple && rule.orderMultiple > 0) quantity = Math.ceil(quantity / rule.orderMultiple) * rule.orderMultiple;
  return Math.round(quantity * 1e6) / 1e6;
}

/**
 * Replenishment (P10, SPEC §5.6): the minimum and maximum of an item in a warehouse, the suggestions a run makes for what fell below its
 * reorder point (on hand − reserved + expected), and turning them into transfer requests (from the rule's source warehouse) or purchase
 * requests (the purchasing module).
 */
@Component({
  selector: 'mk-inv-replenishment-page',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe, QuantityPipe, CanDirective, Page, DataGrid, GridCell, MkDialog, MkDialogFooter, MkButton, MkNumberInput, MkSelect, MkSwitch, ItemPicker, WarehousePicker, PartnerPicker, Field, Badge, StatusChip, Icon, MK_TABS],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'inventory.replenishment.title' | t" [subtitle]="'inventory.replenishment.hint' | t" width="wide">
      <ng-container mkActions>
        @if (current() === 'suggestions') {
          <button *mkCan="'inv.replenishment.create'; module: module" type="button" mkButton="outlined" [loading]="running()" (click)="run()"><mk-icon name="refresh" />{{ 'inventory.replenishment.run' | t }}</button>
        } @else {
          <a *mkCan="'inv.replenishment.edit'; module: module" mkButton="outlined" routerLink="/imports/inv.reorderRules"><mk-icon name="file-up" />{{ 'inventory.imports.open' | t }}</a>
          <button *mkCan="'inv.replenishment.edit'; module: module" type="button" mkButton="filled" (click)="openRule(null)"><mk-icon name="plus" />{{ 'inventory.replenishment.newRule' | t }}</button>
        }
      </ng-container>
      <mk-tabs [value]="current()" (valueChange)="select($any($event))">
        <mk-tab-list [ariaLabel]="'inventory.replenishment.title' | t">
          <mk-tab value="suggestions">{{ 'inventory.replenishment.suggestions' | t }}</mk-tab>
          <mk-tab value="rules">{{ 'inventory.replenishment.rules' | t }}</mk-tab>
        </mk-tab-list>
        <mk-tab-panel value="suggestions">
          <mk-data-grid
            gridId="inv.replenishment"
            [source]="suggestions"
            [selectable]="canConvert()"
            [(selection)]="selected"
            [clickable]="false"
            [rowActions]="canDismiss() ? suggestionActions : null"
            [emptyTitle]="'inventory.replenishment.noSuggestions' | t"
            [emptyMessage]="'inventory.replenishment.noSuggestionsHint' | t"
          >
            <mk-switch mkGridActions [value]="openOnly()" (valueChange)="openOnly.set($event)" [label]="'inventory.replenishment.openOnly' | t" />
            @if (selected().length) {
              <button mkGridActions type="button" mkButton="filled" size="sm" [loading]="converting()" (click)="convert()"><mk-icon name="file-plus" />{{ 'inventory.replenishment.convert' | t: { count: selected().length } }}</button>
            }
            <ng-template mkCell="method" let-row>
              <mk-badge [tone]="$any(row).method === 'Transfer' ? 'info' : 'attention'">{{ 'inventory.replenishment.methods.' + $any(row).method | t }}</mk-badge>
            </ng-template>
            <ng-template mkCell="status" let-row>
              <mk-status-chip [tone]="$any(row).status === 'Open' ? 'tertiary' : $any(row).status === 'Converted' ? 'primary' : 'outline'">{{ 'inventory.replenishment.statuses.' + $any(row).status | t }}</mk-status-chip>
            </ng-template>
            <ng-template mkCell="suggestedQuantity" let-row><bdi dir="ltr" class="mk-num strong">{{ $any(row).suggestedQuantity | mkQty }}</bdi></ng-template>
          </mk-data-grid>
        </mk-tab-panel>
        <mk-tab-panel value="rules">
          <mk-data-grid gridId="inv.reorderRules" [source]="rules" [rowActions]="canEdit() ? ruleActions : null" [clickable]="canEdit()" [emptyTitle]="'inventory.replenishment.noRules' | t" [emptyMessage]="'inventory.replenishment.noRulesHint' | t" (rowClick)="editRow($event)">
            <ng-template mkCell="isBelow" let-row>
              @if ($any(row).isBelow) {
                <mk-badge tone="danger">{{ 'inventory.replenishment.below' | t }}</mk-badge>
              }
            </ng-template>
            <ng-template mkCell="isActive" let-row>
              <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
            </ng-template>
          </mk-data-grid>
        </mk-tab-panel>
      </mk-tabs>
    </mk-page>

    <mk-dialog [(visible)]="editing" [header]="(rule() ? 'inventory.replenishment.editRule' : 'inventory.replenishment.newRule') | t" width="36rem">
      <form id="mk-inv-rule" class="form" [formGroup]="form" (ngSubmit)="saveRule()" novalidate>
        <div class="two">
          <mk-field for="r-warehouse" [label]="'inventory.fields.warehouse' | t" [control]="form.controls.warehouseId" required>
            <mk-warehouse-picker inputId="r-warehouse" formControlName="warehouseId" [readonly]="!!rule()" />
          </mk-field>
          <mk-field for="r-item" [label]="'inventory.fields.item' | t" [control]="form.controls.itemId" required>
            <mk-item-picker inputId="r-item" formControlName="itemId" [readonly]="!!rule()" scanButton (picked)="onItem($event)" />
          </mk-field>
          <mk-field for="r-min" [label]="'inventory.replenishment.min' | t" [control]="form.controls.minQuantity" required>
            <mk-number-input inputId="r-min" formControlName="minQuantity" [min]="0" [fractionDigits]="6" />
          </mk-field>
          <mk-field for="r-max" [label]="'inventory.replenishment.max' | t" [hint]="'inventory.replenishment.maxHint' | t" [control]="form.controls.maxQuantity">
            <mk-number-input inputId="r-max" formControlName="maxQuantity" [min]="0" [fractionDigits]="6" />
          </mk-field>
          <mk-field for="r-point" [label]="'inventory.replenishment.point' | t" [hint]="'inventory.replenishment.pointHint' | t" [control]="form.controls.reorderPoint">
            <mk-number-input inputId="r-point" formControlName="reorderPoint" [min]="0" [fractionDigits]="6" />
          </mk-field>
          <mk-field for="r-multiple" [label]="'inventory.replenishment.multiple' | t" [hint]="'inventory.replenishment.multipleHint' | t" [control]="form.controls.orderMultiple">
            <mk-number-input inputId="r-multiple" formControlName="orderMultiple" [min]="0" [fractionDigits]="6" />
          </mk-field>
          <mk-field for="r-source" [label]="'inventory.replenishment.source' | t" [hint]="'inventory.replenishment.sourceHint' | t" [control]="form.controls.sourceWarehouseId">
            <mk-select inputId="r-source" formControlName="sourceWarehouseId" [options]="sources()" clearable filter [placeholder]="'inventory.replenishment.buy' | t" />
          </mk-field>
          @if (!form.controls.sourceWarehouseId.value) {
            <mk-field for="r-vendor" [label]="'inventory.replenishment.vendor' | t" [control]="form.controls.preferredVendorId">
              <mk-partner-picker inputId="r-vendor" formControlName="preferredVendorId" role="Vendor" />
            </mk-field>
          }
          <mk-switch class="wide" formControlName="isActive" [label]="'common.active' | t" />
        </div>
        @if (error()) {
          <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="editing.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="mk-inv-rule" mkButton="filled" [loading]="saving()">{{ 'common.save' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .strong { font-weight: 700; }
    .form { display: grid; gap: 14px; }
    .two { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr)); }
    .two .wide { grid-column: 1 / -1; }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class ReplenishmentPage {
  private readonly api = inject(InventoryApi);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  private readonly names = inject(InvNames);

  /** Query parameters: the tab, and the warehouse of the below-reorder alert. */
  readonly tab = input<'suggestions' | 'rules' | null>(null);
  readonly warehouseId = input<string | null>(null);

  protected readonly module = INVENTORY_MODULE;
  protected readonly current = computed(() => this.tab() ?? 'suggestions');
  protected readonly openOnly = signal(true);
  protected readonly selected = signal<SuggestionRow[]>([]);
  protected readonly running = signal(false);
  protected readonly converting = signal(false);
  protected readonly editing = signal(false);
  protected readonly rule = signal<ReorderRuleDto | null>(null);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly canConvert = computed(() => this.session.can('inv.replenishment.create', INVENTORY_MODULE));
  protected readonly canDismiss = computed(() => this.session.can('inv.replenishment.edit', INVENTORY_MODULE));
  protected readonly canEdit = computed(() => this.session.can('inv.replenishment.edit', INVENTORY_MODULE));

  private readonly suggestionFilters = computed<ListFilter[]>(() => [...(this.openOnly() ? [eq('status', 'Open')] : []), ...(this.warehouseId() ? [eq('warehouseId', this.warehouseId())] : [])]);
  private readonly ruleFilters = computed<ListFilter[]>(() => (this.warehouseId() ? [eq('warehouseId', this.warehouseId())] : []));
  protected readonly suggestions = invList<SuggestionRow>('inv.replenishment', {
    fixed: this.suggestionFilters,
    columns: {
      warehouseCode: { ltr: true, width: '120px', mobile: 'meta' },
      itemCode: { ltr: true, width: '130px', mobile: 'meta' },
      itemName: itemNameColumn<SuggestionRow>(this.i18n),
      method: { type: 'custom', width: '120px' },
      sourceWarehouseCode: { ltr: true },
      suggestedQuantity: { type: 'custom', mobile: 'status' },
      status: { type: 'custom', width: '130px' },
      targetNumber: { ltr: true },
    },
  });
  protected readonly rules = invList<RuleRow>('inv.reorderRules', {
    fixed: this.ruleFilters,
    columns: {
      warehouseCode: { ltr: true, width: '120px', mobile: 'meta' },
      itemCode: { ltr: true, width: '130px', mobile: 'meta' },
      itemName: itemNameColumn<RuleRow>(this.i18n),
      sourceWarehouseCode: { ltr: true },
      isBelow: { type: 'custom', width: '130px', mobile: 'status' },
      isActive: { type: 'custom', width: '110px' },
    },
  });

  protected readonly form = inject(FormBuilder).nonNullable.group({
    warehouseId: [null as string | null, Validators.required],
    itemId: [null as string | null, Validators.required],
    minQuantity: [0 as number | null, [Validators.required, Validators.min(0)]],
    maxQuantity: [null as number | null],
    reorderPoint: [null as number | null],
    orderMultiple: [null as number | null],
    sourceWarehouseId: [null as string | null],
    preferredVendorId: [null as string | null],
    isActive: [true],
  });
  private readonly ruleWarehouse = signal<string | null>(null);
  protected readonly sources = computed(() => {
    const target = this.names.warehouse(this.ruleWarehouse());
    return this.names
      .transferWarehouses()
      .filter((w) => w.id !== this.ruleWarehouse() && (!target || w.companyId === target.companyId))
      .map((w) => ({ value: w.id, label: this.i18n.name(w), hint: w.code }));
  });
  private ready = { suggestions: false, rules: false };

  constructor() {
    void this.names.loadWarehouses();
    void this.names.loadTransferWarehouses();
    this.form.controls.warehouseId.valueChanges.subscribe((id) => this.ruleWarehouse.set(id));
    void this.suggestions.load().then(() => (this.ready.suggestions = true));
    void this.rules.load().then(() => (this.ready.rules = true));
    effect(() => {
      this.suggestionFilters();
      untracked(() => this.ready.suggestions && void this.suggestions.refilter());
    });
    effect(() => {
      this.ruleFilters();
      untracked(() => this.ready.rules && void this.rules.refilter());
    });
  }

  protected select(tab: 'suggestions' | 'rules'): void {
    void this.router.navigate([], { queryParams: { tab: tab === 'suggestions' ? null : tab }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected async run(): Promise<void> {
    this.running.set(true);
    try {
      const result = await this.api.runReplenishment(null, this.warehouseId());
      this.notify.success('inventory.replenishment.ran', { rules: result.rules, below: result.below, suggestions: result.suggestions });
      await this.suggestions.reload();
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.running.set(false);
    }
  }

  protected async convert(): Promise<void> {
    const ids = this.selected().filter((s) => s.status === 'Open').map((s) => s.id);
    if (!ids.length) return;
    this.converting.set(true);
    try {
      const result = await this.api.convertSuggestions(ids, todayIso());
      if (result.documents.length) this.notify.success('inventory.replenishment.converted', { count: result.documents.length, numbers: result.documents.map((d) => d.number ?? '').filter(Boolean).join('، ') });
      if (result.recorded.length) this.notify.info('inventory.replenishment.recorded', { count: result.recorded.length });
      this.selected.set([]);
      await this.suggestions.reload();
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.converting.set(false);
    }
  }

  protected readonly suggestionActions = (row: SuggestionRow): MenuItem[] =>
    row.status === 'Open' ? [{ label: this.i18n.t('inventory.replenishment.dismiss'), icon: 'ban', danger: true, command: () => void this.dismiss(row) }] : [];

  private async dismiss(row: SuggestionRow): Promise<void> {
    try {
      await this.api.dismissSuggestion(row.id);
      this.notify.success('inventory.replenishment.dismissed', { item: row.itemCode });
      await this.suggestions.reload();
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  // ---- Rules ---------------------------------------------------------------------------------

  protected readonly ruleActions = (row: RuleRow): MenuItem[] => [
    { label: this.i18n.t('common.edit'), icon: 'pencil', command: () => void this.editRow(row) },
    { label: this.i18n.t('common.delete'), icon: 'trash', danger: true, command: () => void this.removeRule(row) },
  ];

  protected async editRow(row: RuleRow): Promise<void> {
    if (!this.canEdit()) return;
    try {
      const found = (await this.api.reorderRules(row.warehouseId, row.itemId)).find((r) => r.id === row.id) ?? null;
      this.openRule(found);
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  protected openRule(rule: ReorderRuleDto | null): void {
    this.rule.set(rule);
    this.error.set(null);
    this.form.reset({
      warehouseId: rule?.warehouseId ?? this.warehouseId() ?? null,
      itemId: rule?.itemId ?? null,
      minQuantity: rule?.minQuantity ?? 0,
      maxQuantity: rule?.maxQuantity ?? null,
      reorderPoint: rule?.reorderPoint ?? null,
      orderMultiple: rule?.orderMultiple ?? null,
      sourceWarehouseId: rule?.sourceWarehouseId ?? null,
      preferredVendorId: rule?.preferredVendorId ?? null,
      isActive: rule?.isActive ?? true,
    });
    this.editing.set(true);
  }

  protected onItem(item: ItemDto | null): void {
    if (item) this.names.remember(item);
  }

  protected async saveRule(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    const body = { ...v, warehouseId: v.warehouseId ?? '', itemId: v.itemId ?? '', minQuantity: v.minQuantity ?? 0, preferredVendorId: v.sourceWarehouseId ? null : v.preferredVendorId, rowVersion: this.rule()?.rowVersion ?? null };
    this.saving.set(true);
    this.error.set(null);
    try {
      const rule = this.rule();
      if (rule) await this.api.updateReorderRule(rule.id, body);
      else await this.api.createReorderRule(body);
      this.editing.set(false);
      this.notify.success('inventory.replenishment.ruleSaved');
      await this.rules.reload();
    } catch (failure) {
      if (!applyServerErrors(this.form, failure)) this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }

  private async removeRule(row: RuleRow): Promise<void> {
    if (!(await this.confirm.ask({ titleKey: 'inventory.replenishment.deleteTitle', messageKey: 'inventory.replenishment.deleteMessage', params: { item: row.itemCode }, acceptKey: 'common.delete', danger: true }))) return;
    try {
      await this.api.deleteReorderRule(row.id);
      await this.rules.reload();
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
