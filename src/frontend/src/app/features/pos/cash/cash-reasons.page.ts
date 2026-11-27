import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ApiError } from '../../../core/api/api-error';
import { PosApi } from '../../../core/api/api-pos';
import type { CashCounterKind, CashReasonDto, PosCashDirection } from '../../../core/api/api-pos.types';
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
import { AccountPicker, TreasuryAccountPicker } from '../../../shared/pickers';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { MenuItem } from '../../../shared/ui/menu';
import { Page } from '../../../shared/ui/page';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { MkSelect } from '../../../shared/ui/select';
import { MkSwitch } from '../../../shared/ui/switch';
import { POS_MODULE } from '../pos.access';
import { PosNames } from '../shared/pos-names';

type Direction = 'In' | 'Out' | 'Both';

/** The API's direction (null for both ways) as the form's choice, and back. Pure. */
export function directionChoice(direction: PosCashDirection | null | undefined): Direction {
  return direction === 'In' || direction === 'Out' ? direction : 'Both';
}
export function directionValue(choice: Direction): PosCashDirection | null {
  return choice === 'Both' ? null : choice;
}

/**
 * The reasons a cashier picks for cash in and out at the till (P13, ADR 0015 §2: "بسبب"), per company: in, out or both, and the other side of
 * the entry — a cash box or bank (a transfer: a float top-up from the main box) or a GL account (leaf, active, not a control account: petty
 * expenses). A reason in use moves to the recycle bin; its movements keep naming it.
 */
@Component({
  selector: 'mk-pos-cash-reasons-page',
  imports: [ReactiveFormsModule, TranslatePipe, CanDirective, Page, DataGrid, GridCell, MkButton, Badge, Icon, MkDialog, MkDialogFooter, Field, MkInput, MkRadioGroup, MkSelect, MkSwitch, AccountPicker, TreasuryAccountPicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'pos.cashReasons.title' | t" [subtitle]="'pos.cashReasons.hint' | t">
      @if (companyOptions().length > 1) {
        <mk-select mkActions class="company" inputId="reasons-company" [options]="companyOptions()" [value]="companyId()" (valueChange)="companyId.set($any($event))" [ariaLabel]="'report.company' | t" />
      }
      <button *mkCan="'pos.setup.edit'; module: module" mkActions type="button" mkButton="filled" (click)="edit(null)"><mk-icon name="plus" />{{ 'pos.cashReasons.new' | t }}</button>
      <mk-data-grid
        gridId="pos.cashReasons"
        [rows]="rows()"
        [columns]="columns()"
        [loading]="loading()"
        [error]="error()"
        [clickable]="canEdit()"
        [rowActions]="canEdit() ? actions : null"
        [emptyTitle]="'pos.cashReasons.empty' | t"
        [emptyMessage]="'pos.cashReasons.emptyHint' | t"
        [emptyActionLabel]="canEdit() ? ('pos.cashReasons.new' | t) : null"
        (emptyAction)="edit(null)"
        (retry)="load()"
        (rowClick)="edit($event)"
      >
        <ng-template mkCell="direction" let-row>
          <mk-badge tone="neutral"><mk-icon [name]="directionIcon($any(row).direction)" [size]="13" />{{ 'pos.direction.' + choice($any(row).direction) | t }}</mk-badge>
        </ng-template>
        <ng-template mkCell="isActive" let-row>
          <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
        </ng-template>
      </mk-data-grid>
    </mk-page>

    <mk-dialog [(visible)]="editing" [header]="(current() ? 'pos.cashReasons.edit' : 'pos.cashReasons.new') | t" width="34rem">
      <form id="pos-reason" class="form" [formGroup]="form" (ngSubmit)="save()" novalidate>
        @if (conflict()) {
          <p class="problem" role="alert"><mk-icon name="exclamation-triangle" [size]="16" />{{ 'errors.CONCURRENCY_CONFLICT' | t }}</p>
        }
        <div class="two">
          <mk-field for="r-code" [label]="'pos.fields.code' | t" [control]="form.controls.code" required>
            <input mkInput id="r-code" formControlName="code" dir="ltr" autocomplete="off" maxlength="30" (input)="upperCode()" />
          </mk-field>
          <mk-field for="r-direction" [label]="'pos.cashReasons.direction' | t">
            <mk-radio-group inputId="r-direction" formControlName="direction" appearance="segmented" [options]="directions()" [ariaLabel]="'pos.cashReasons.direction' | t" />
          </mk-field>
          <mk-field for="r-ar" [label]="'pos.fields.nameAr' | t" [control]="form.controls.nameAr" required><input mkInput id="r-ar" formControlName="nameAr" dir="rtl" lang="ar" /></mk-field>
          <mk-field for="r-en" [label]="'pos.fields.nameEn' | t" [control]="form.controls.nameEn"><input mkInput id="r-en" formControlName="nameEn" dir="ltr" lang="en" /></mk-field>
          <mk-field for="r-kind" class="wide" [label]="'pos.cashReasons.counterKind' | t" [hint]="'pos.cashReasons.counterHint.' + form.controls.counterKind.value | t">
            <mk-radio-group inputId="r-kind" formControlName="counterKind" appearance="segmented" [options]="kinds()" [ariaLabel]="'pos.cashReasons.counterKind' | t" />
          </mk-field>
          <mk-field for="r-account" class="wide" [label]="'pos.cashReasons.counter' | t" [control]="form.controls.counterAccountId" required>
            @if (form.controls.counterKind.value === 'TreasuryAccount') {
              <mk-treasury-account-picker inputId="r-account" formControlName="counterAccountId" [companyId]="companyId()" />
            } @else {
              <mk-account-picker inputId="r-account" formControlName="counterAccountId" [companyId]="companyId()" noControl />
            }
          </mk-field>
          <mk-switch class="wide" formControlName="isActive" [label]="'common.active' | t" />
        </div>
        @if (saveError()) {
          <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ saveError() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="editing.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="pos-reason" mkButton="filled" [loading]="saving()">{{ 'common.save' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .company { min-inline-size: 200px; }
    .form { display: grid; gap: 14px; }
    .two { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr)); }
    .two .wide { grid-column: 1 / -1; }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class CashReasonsPage {
  private readonly api = inject(PosApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly lookups = inject(Lookups);
  private readonly names = inject(PosNames);
  protected readonly module = POS_MODULE;

  protected readonly companyId = signal<string | null>(null);
  protected readonly reasons = signal<CashReasonDto[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly editing = signal(false);
  protected readonly current = signal<CashReasonDto | null>(null);
  protected readonly saving = signal(false);
  protected readonly saveError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  private readonly counterNames = signal<ReadonlyMap<string, string>>(new Map());

  protected readonly canEdit = computed(() => this.session.can('pos.setup.edit', POS_MODULE));
  protected readonly companyOptions = computed(() => this.branches.companies().map((c) => ({ value: c.id, label: this.i18n.name(c), hint: c.code })));
  protected readonly directions = computed(() => (['In', 'Out', 'Both'] as const).map((value) => ({ value, label: this.i18n.t(`pos.direction.${value}`) })));
  protected readonly kinds = computed(() => (['TreasuryAccount', 'GlAccount'] as const).map((value) => ({ value, label: this.i18n.t(`pos.cashReasons.kinds.${value}`) })));
  protected readonly rows = computed(() => this.reasons());
  protected readonly columns = computed<GridColumn<CashReasonDto>[]>(() => [
    { field: 'code', headerKey: 'pos.fields.code', ltr: true, sortable: true, filter: 'text', mobile: 'meta', width: '130px' },
    { field: 'nameAr', headerKey: 'pos.fields.name', value: (r) => this.i18n.name(r), sortable: true, filter: 'text', mobile: 'title' },
    { field: 'direction', headerKey: 'pos.cashReasons.direction', type: 'custom', value: (r) => directionChoice(r.direction), groupable: true, sortable: true, width: '140px', mobile: 'status' },
    { field: 'counterKind', headerKey: 'pos.cashReasons.counterKind', value: (r) => this.i18n.t(`pos.cashReasons.kinds.${r.counterKind}`), groupable: true, sortable: true, width: '170px' },
    { field: 'counterAccountId', headerKey: 'pos.cashReasons.counter', value: (r) => this.counterNames().get(r.counterAccountId) ?? '—', sortable: true, mobile: 'subtitle' },
    { field: 'isActive', headerKey: 'common.status', type: 'custom', value: (r) => (r.isActive ? 1 : 0), groupable: true, width: '110px' },
  ]);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    code: ['', [Validators.required, Validators.maxLength(30)]],
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', Validators.maxLength(200)],
    direction: ['Both' as Direction],
    counterKind: ['GlAccount' as CashCounterKind],
    counterAccountId: [null as string | null, Validators.required],
    isActive: [true],
  });

  constructor() {
    effect(() => {
      const company = this.branches.company()?.id ?? null;
      untracked(() => {
        if (!this.companyId()) this.companyId.set(company);
      });
    });
    effect(() => {
      this.companyId();
      untracked(() => void this.load());
    });
    // A new kind clears the account of the other kind.
    this.form.controls.counterKind.valueChanges.subscribe(() => this.form.controls.counterAccountId.setValue(null));
  }

  protected async load(): Promise<void> {
    const company = this.companyId();
    if (!company) return;
    this.loading.set(true);
    this.error.set(null);
    try {
      const list = await this.api.cashReasons(company);
      this.reasons.set(list);
      void this.loadCounters(company);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  /** The names of the counter accounts (cash boxes, banks, GL accounts), as far as the user may read them. */
  private async loadCounters(company: string): Promise<void> {
    const [treasury, accounts] = await Promise.all([this.lookups.treasuryAccounts(company).catch(() => []), this.lookups.accounts(company).catch(() => [])]);
    const map = new Map<string, string>();
    for (const a of accounts) map.set(a.id, `${a.code} · ${this.i18n.name(a)}`);
    for (const a of treasury) map.set(a.id, `${a.code} · ${this.i18n.name(a)}`);
    this.counterNames.set(map);
  }

  protected choice(direction: PosCashDirection | null): Direction {
    return directionChoice(direction);
  }

  protected directionIcon(direction: PosCashDirection | null): 'arrow-down' | 'arrow-up' | 'arrow-left-right' {
    return direction === 'In' ? 'arrow-down' : direction === 'Out' ? 'arrow-up' : 'arrow-left-right';
  }

  protected upperCode(): void {
    const control = this.form.controls.code;
    const upper = control.value.toUpperCase();
    if (upper !== control.value) control.setValue(upper);
  }

  protected readonly actions = (r: CashReasonDto): MenuItem[] => [
    { label: this.i18n.t('common.edit'), icon: 'pencil', command: () => this.edit(r) },
    { label: this.i18n.t('common.delete'), icon: 'trash', danger: true, command: () => void this.remove(r) },
  ];

  protected edit(r: CashReasonDto | null): void {
    if (!this.canEdit()) return;
    this.current.set(r);
    this.saveError.set(null);
    this.conflict.set(false);
    this.form.reset(
      {
        code: r?.code ?? '',
        nameAr: r?.nameAr ?? '',
        nameEn: r && r.nameEn !== r.nameAr ? r.nameEn : '',
        direction: directionChoice(r?.direction ?? null),
        counterKind: r?.counterKind ?? 'GlAccount',
        counterAccountId: r?.counterAccountId ?? null,
        isActive: r?.isActive ?? true,
      },
      { emitEvent: false },
    );
    this.editing.set(true);
  }

  protected async save(): Promise<void> {
    const company = this.companyId();
    if (!company) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    const current = this.current();
    const body = {
      code: v.code.trim().toUpperCase(),
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim() || null,
      companyId: company,
      direction: directionValue(v.direction),
      counterKind: v.counterKind,
      counterAccountId: v.counterAccountId ?? '',
      isActive: v.isActive,
      rowVersion: current?.rowVersion ?? null,
    };
    this.saving.set(true);
    this.saveError.set(null);
    try {
      const saved = current ? await this.api.updateCashReason(current.id, body) : await this.api.createCashReason(body);
      this.editing.set(false);
      this.notify.success('pos.cashReasons.saved', { code: saved.code });
      void this.names.loadReasons(true);
      await this.load();
    } catch (failure) {
      const code = ApiError.from(failure).code;
      if (code === 'CONCURRENCY_CONFLICT') this.conflict.set(true);
      if (code === 'POS_DUPLICATE_CODE') {
        this.form.controls.code.setErrors({ server: code });
        this.form.controls.code.markAsTouched();
      } else if (!applyServerErrors(this.form, failure)) {
        this.saveError.set(this.errors.describe(failure));
      }
    } finally {
      this.saving.set(false);
    }
  }

  private async remove(r: CashReasonDto): Promise<void> {
    if (!(await this.confirm.ask({ titleKey: 'pos.cashReasons.deleteTitle', messageKey: 'pos.cashReasons.deleteMessage', params: { code: r.code }, acceptKey: 'common.delete', danger: true }))) return;
    try {
      await this.api.deleteCashReason(r.id);
      this.notify.success('pos.cashReasons.deleted', { code: r.code });
      void this.names.loadReasons(true);
      await this.load();
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
