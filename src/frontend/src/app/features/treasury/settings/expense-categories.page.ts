import { ChangeDetectionStrategy, Component, computed, effect, inject, model, input, output, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { TreasuryApi } from '../../../core/api/api-treasury';
import type { ExpenseCategoryDto } from '../../../core/api/api-treasury.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { Lookups } from '../../../shared/lookups/lookups';
import { AccountPicker, DimensionPicker } from '../../../shared/pickers';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { MenuItem } from '../../../shared/ui/menu';
import { Page } from '../../../shared/ui/page';
import { MkSwitch } from '../../../shared/ui/switch';
import { loadable } from '../../../shared/util/loadable';
import { TREASURY_MODULE } from '../treasury.access';
import { TreasuryLookups } from '../treasury-lookups';

/** An expense category: its ledger account (an expense leaf) and the cost center it charges by default. */
@Component({
  selector: 'mk-expense-category-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, Field, MkInput, MkSwitch, MkButton, AccountPicker, DimensionPicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="(category() ? 'treasury.categories.edit' : 'treasury.categories.new') | t" width="32rem">
      <form id="category-form" class="form" [formGroup]="form" (ngSubmit)="save()" novalidate>
        <mk-field for="ec-code" [label]="'treasury.account.code' | t" [control]="form.controls.code" required>
          <input mkInput id="ec-code" formControlName="code" dir="ltr" autocomplete="off" />
        </mk-field>
        <mk-field for="ec-name-ar" [label]="'treasury.account.nameAr' | t" [control]="form.controls.nameAr" required>
          <input mkInput id="ec-name-ar" formControlName="nameAr" dir="rtl" autocomplete="off" />
        </mk-field>
        <mk-field for="ec-name-en" [label]="'treasury.account.nameEn' | t" [control]="form.controls.nameEn">
          <input mkInput id="ec-name-en" formControlName="nameEn" dir="ltr" autocomplete="off" />
        </mk-field>
        <mk-field for="ec-account" [label]="'treasury.categories.account' | t" [hint]="'treasury.categories.accountHint' | t" [control]="form.controls.accountId" required>
          <mk-account-picker inputId="ec-account" formControlName="accountId" [companyId]="companyId()" [types]="expenseTypes" noControl />
        </mk-field>
        <mk-field for="ec-cc" [label]="'lines.costCenter' | t" [control]="form.controls.costCenterId">
          <mk-dimension-picker inputId="ec-cc" formControlName="costCenterId" [companyId]="companyId()" clearable />
        </mk-field>
        <mk-field for="ec-active" [label]="'common.status' | t">
          <mk-switch inputId="ec-active" formControlName="isActive" [label]="(form.controls.isActive.value ? 'common.active' : 'common.inactive') | t" />
        </mk-field>
        <mk-field for="ec-notes" [label]="'treasury.documents.notes' | t" [control]="form.controls.notes">
          <input mkInput id="ec-notes" formControlName="notes" dir="auto" />
        </mk-field>
        @if (error(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="category-form" mkButton="filled" [loading]="busy()">{{ (category() ? 'common.save' : 'common.create') | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .error { margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class ExpenseCategoryDialog {
  private readonly api = inject(TreasuryApi);
  private readonly treasury = inject(TreasuryLookups);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);

  readonly visible = model(false);
  readonly category = input<ExpenseCategoryDto | null>(null);
  readonly companyId = input<string | null>(null);
  readonly saved = output<ExpenseCategoryDto>();

  protected readonly expenseTypes = ['Expense'] as const;
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly form = new FormGroup({
    code: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(20)] }),
    nameAr: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(200)] }),
    nameEn: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(200)] }),
    accountId: new FormControl<string | null>(null, [Validators.required]),
    costCenterId: new FormControl<string | null>(null),
    isActive: new FormControl(true, { nonNullable: true }),
    notes: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(500)] }),
  });

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      const c = this.category();
      untracked(() => {
        this.error.set(null);
        this.form.reset({ code: c?.code ?? '', nameAr: c?.nameAr ?? '', nameEn: c?.nameEn ?? '', accountId: c?.accountId ?? null, costCenterId: c?.costCenterId ?? null, isActive: c?.isActive ?? true, notes: c?.notes ?? '' });
      });
    });
  }

  protected async save(): Promise<void> {
    const companyId = this.category()?.companyId ?? this.companyId();
    if (this.busy() || !companyId) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    const current = this.category();
    const body = {
      companyId,
      code: v.code.trim(),
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim() || null,
      accountId: v.accountId!,
      costCenterId: v.costCenterId,
      isActive: v.isActive,
      notes: v.notes.trim() || null,
      rowVersion: current?.rowVersion ?? null,
    };
    this.busy.set(true);
    this.error.set(null);
    try {
      const saved = current ? await this.api.updateExpenseCategory(current.id, body) : await this.api.createExpenseCategory(body);
      this.treasury.invalidate('categories');
      this.visible.set(false);
      this.saved.emit(saved);
    } catch (failure) {
      this.error.set(applyServerErrors(this.form, failure) ? this.i18n.t('errors.VALIDATION_FAILED') : this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }
}

/**
 * Expense categories (petty cash and expense vouchers): each posts to its own expense account, with a default cost
 * center. One in use cannot be deleted: switch it off instead.
 */
@Component({
  selector: 'mk-expense-categories-page',
  imports: [TranslatePipe, CanDirective, Page, DataGrid, GridCell, MkButton, Badge, Icon, ExpenseCategoryDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'treasury.categories.title' | t" [subtitle]="'treasury.categories.hint' | t">
      <mk-data-grid
        gridId="tr.expenseCategories"
        [rows]="categories.value() ?? []"
        [columns]="columns()"
        [loading]="categories.loading()"
        [error]="categories.error()"
        [clickable]="canEdit()"
        [rowActions]="canEdit() ? actions : null"
        [emptyTitle]="'treasury.categories.empty' | t"
        [emptyMessage]="'treasury.categories.emptyHint' | t"
        [emptyActionLabel]="canCreate() ? ('treasury.categories.new' | t) : null"
        (emptyAction)="edit(null)"
        (retry)="categories.load()"
        (rowClick)="canEdit() && edit($event)"
      >
        <button *mkCan="'tr.setup.create'; module: MODULE" mkGridActions type="button" mkButton="filled" size="sm" (click)="edit(null)"><mk-icon name="plus" />{{ 'treasury.categories.new' | t }}</button>
        <ng-template mkCell="isActive" let-row>
          <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
        </ng-template>
      </mk-data-grid>
    </mk-page>
    <mk-expense-category-dialog [(visible)]="open" [category]="chosen()" [companyId]="companyId()" (saved)="saved($event)" />
  `,
})
export class ExpenseCategoriesPage {
  private readonly api = inject(TreasuryApi);
  private readonly lookups = inject(Lookups);
  private readonly treasury = inject(TreasuryLookups);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly i18n = inject(I18n);

  protected readonly MODULE = TREASURY_MODULE;
  protected readonly companyId = computed(() => this.branches.company()?.id ?? null);
  protected readonly canEdit = computed(() => this.session.can('tr.setup.edit', TREASURY_MODULE));
  protected readonly canCreate = computed(() => this.session.can('tr.setup.create', TREASURY_MODULE));
  protected readonly categories = loadable(() => this.api.expenseCategories(this.companyId()));
  protected readonly open = signal(false);
  protected readonly chosen = signal<ExpenseCategoryDto | null>(null);
  private readonly accountCodes = signal<Record<string, string>>({});

  protected readonly columns = computed<GridColumn<ExpenseCategoryDto>[]>(() => [
    { field: 'code', headerKey: 'treasury.account.code', ltr: true, width: '120px', mobile: 'meta' },
    { field: 'name', headerKey: 'treasury.custodians.name', value: (c) => this.i18n.name(c), mobile: 'title' },
    { field: 'accountId', headerKey: 'treasury.categories.account', value: (c) => this.accountCodes()[c.accountId] ?? '', mobile: 'subtitle' },
    { field: 'notes', headerKey: 'treasury.documents.notes', value: (c) => c.notes ?? '', hidden: true },
    { field: 'isActive', headerKey: 'common.status', type: 'custom', width: '120px', mobile: 'status' },
  ]);

  protected readonly actions = (c: ExpenseCategoryDto): MenuItem[] => [
    { label: this.i18n.t('common.edit'), icon: 'pencil', command: () => this.edit(c) },
    { label: this.i18n.t('common.delete'), icon: 'trash', danger: true, command: () => void this.remove(c) },
  ];

  constructor() {
    effect(() => {
      const company = this.companyId();
      untracked(() => {
        void this.categories.load();
        void this.lookups.accounts(company).then(
          (list) => this.accountCodes.set(Object.fromEntries(list.map((a) => [a.id, `${a.code} · ${this.i18n.name(a)}`]))),
          () => undefined,
        );
      });
    });
  }

  protected edit(category: ExpenseCategoryDto | null): void {
    this.chosen.set(category);
    this.open.set(true);
  }

  protected saved(category: ExpenseCategoryDto): void {
    this.notify.success('treasury.categories.saved', { name: this.i18n.name(category) });
    void this.categories.load();
  }

  private async remove(c: ExpenseCategoryDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'treasury.categories.deleteTitle', messageKey: 'treasury.categories.deleteText', params: { name: this.i18n.name(c) }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.removeExpenseCategory(c.id);
      this.treasury.invalidate('categories');
      this.notify.success('treasury.categories.deleted', { name: this.i18n.name(c) });
      void this.categories.load();
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
