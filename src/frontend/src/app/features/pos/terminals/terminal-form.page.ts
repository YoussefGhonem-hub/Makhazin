import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { map, startWith } from 'rxjs';
import { ApiError } from '../../../core/api/api-error';
import { PosApi } from '../../../core/api/api-pos';
import type { PaymentMethodDto, PosDeviceDto, PosPaymentKind, TerminalDto } from '../../../core/api/api-pos.types';
import type { TreasuryAccountDto } from '../../../core/api/api-treasury.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { HasUnsavedChanges, warnBeforeUnload } from '../../../shared/forms/unsaved-changes';
import { Lookups } from '../../../shared/lookups/lookups';
import { TreasuryAccountPicker, WarehousePicker } from '../../../shared/pickers';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { ConfirmService } from '../../../shared/ui/confirm';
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
import { RegisterNote } from '../devices/device-notes';
import { RevokeDialog } from '../devices/revoke-dialog';
import { POS_MODULE } from '../pos.access';
import { PosNames } from '../shared/pos-names';
import { PosDeviceHealth, PosEtaState } from '../shared/pos-parts';
import { TERMINAL_CODE, defaultMethods, deadlineFromIssue, lastContact, levelTone, methodBodies, methodProblems, nextMethodKey, terminalCode, type MethodDraft, type MethodProblem } from '../shared/pos-rules';

const KINDS: readonly PosPaymentKind[] = ['Cash', 'Card', 'Other'];

type MethodGroup = FormGroup<{
  key: FormControl<string>;
  kind: FormControl<PosPaymentKind>;
  nameAr: FormControl<string>;
  nameEn: FormControl<string>;
  treasuryAccountId: FormControl<string | null>;
  isActive: FormControl<boolean>;
}>;

/**
 * A terminal (P13, ADR 0015 §2): its code (fixed once a device is registered: the devices' numbers start with it), names, branch, the
 * branch's warehouse it sells from, its cash box (the till), whether its devices must be trusted devices of the branch and whether one shift
 * may be open at a time; its tenders — exactly one active cash method, on the cash box; cards on a bank (card-clearing) account — and the
 * devices registered on it, which can be activated at the ETA or blocked. Saves carry the row version (CONCURRENCY_CONFLICT → reload).
 */
@Component({
  selector: 'mk-pos-terminal-form-page',
  imports: [
    ReactiveFormsModule,
    TranslatePipe,
    DatePipe,
    Page,
    FormLayout,
    FormSection,
    Field,
    EnterNext,
    MkInput,
    MkSelect,
    MkSwitch,
    MkRadioGroup,
    MkButton,
    MkIconButton,
    Icon,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    WarehousePicker,
    TreasuryAccountPicker,
    DataGrid,
    GridCell,
    PosDeviceHealth,
    PosEtaState,
    RegisterNote,
    RevokeDialog,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()">
      @if (terminal() && canEdit()) {
        <button mkActions type="button" mkButton="danger-text" (click)="remove()"><mk-icon name="trash" />{{ 'common.delete' | t }}</button>
      }
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading"><mk-skeleton height="420px" radius="18px" /></ng-template>
        <ng-template mkState="content">
          <form [formGroup]="form" mkEnterNext (ngSubmit)="save()" novalidate>
            <mk-form-layout>
              @if (conflict()) {
                <div class="banner danger" role="alert">
                  <mk-icon name="exclamation-triangle" [size]="18" /><span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
                  <button type="button" mkButton="text" size="sm" (click)="load()">{{ 'common.reload' | t }}</button>
                </div>
              }
              <mk-form-section [title]="'pos.terminals.identity' | t">
                <mk-field for="t-code" [label]="'pos.fields.code' | t" [hint]="codeHint()" [control]="form.controls.code" patternKey="pos.validation.terminalCode" required>
                  <input mkInput id="t-code" formControlName="code" dir="ltr" autocomplete="off" maxlength="10" (input)="upperCode()" />
                </mk-field>
                <mk-field for="t-ar" [label]="'pos.fields.nameAr' | t" [control]="form.controls.nameAr" required><input mkInput id="t-ar" formControlName="nameAr" dir="rtl" lang="ar" /></mk-field>
                <mk-field for="t-en" [label]="'pos.fields.nameEn' | t" [control]="form.controls.nameEn"><input mkInput id="t-en" formControlName="nameEn" dir="ltr" lang="en" /></mk-field>
                <mk-field for="t-branch" [label]="'pos.fields.branch' | t" [control]="form.controls.branchId" required>
                  <mk-select inputId="t-branch" formControlName="branchId" [options]="branchOptions()" filter />
                </mk-field>
                <mk-field for="t-warehouse" [label]="'pos.fields.warehouse' | t" [hint]="'pos.terminals.warehouseHint' | t" [control]="form.controls.warehouseId" required>
                  <mk-warehouse-picker inputId="t-warehouse" formControlName="warehouseId" [branchId]="value().branchId" [companyId]="companyId()" />
                </mk-field>
                <mk-field for="t-box" [label]="'pos.fields.cashBox' | t" [hint]="'pos.terminals.cashBoxHint' | t" [control]="form.controls.cashBoxId" required>
                  <mk-treasury-account-picker inputId="t-box" formControlName="cashBoxId" kind="CashBox" [companyId]="companyId()" />
                </mk-field>
              </mk-form-section>

              <mk-form-section [title]="'pos.terminals.rules' | t" [description]="'pos.terminals.rulesHint' | t">
                <div class="switch wide">
                  <mk-switch formControlName="requiresTrustedDevice" [label]="'pos.terminals.requiresTrusted' | t" />
                  <p class="hint">{{ 'pos.terminals.requiresTrustedHint' | t }}</p>
                </div>
                <div class="switch wide">
                  <mk-switch formControlName="oneShiftAtATime" [label]="'pos.terminals.oneShift' | t" />
                  <p class="hint">{{ 'pos.terminals.oneShiftHint' | t }}</p>
                </div>
                <div class="switch wide">
                  <mk-switch formControlName="isActive" [label]="'common.active' | t" />
                  <p class="hint">{{ 'pos.terminals.activeHint' | t }}</p>
                </div>
                <mk-field for="t-notes" class="wide" [label]="'pos.fields.notes' | t" [control]="form.controls.notes"><textarea mkInput autosize id="t-notes" formControlName="notes" rows="2" dir="auto"></textarea></mk-field>
              </mk-form-section>

              <section class="panel" aria-labelledby="t-methods" formArrayName="paymentMethods">
                <div class="panel-head">
                  <h2 id="t-methods"><mk-icon name="wallet" [size]="18" />{{ 'pos.terminals.methods' | t }}</h2>
                  @if (canEdit()) {
                    <div class="row">
                      <button type="button" mkButton="tonal" size="sm" (click)="addMethod('Card')"><mk-icon name="credit-card" />{{ 'pos.terminals.addCard' | t }}</button>
                      <button type="button" mkButton="text" size="sm" (click)="addMethod('Other')"><mk-icon name="plus" />{{ 'pos.terminals.addOther' | t }}</button>
                    </div>
                  }
                </div>
                <p class="hint">{{ 'pos.terminals.methodsHint' | t }}</p>
                <ol class="methods">
                  @for (group of methods.controls; track group; let i = $index; let first = $first; let last = $last) {
                    <li class="method" [formGroupName]="i" [class.inactive]="!group.controls.isActive.value">
                      <div class="method-head">
                        <span class="order"><bdi dir="ltr" class="mk-num">{{ i + 1 }}</bdi></span>
                        <mk-radio-group [inputId]="'m-kind-' + i" formControlName="kind" appearance="segmented" [options]="kindOptions()" [ariaLabel]="'pos.fields.kind' | t" />
                        <span class="spacer"></span>
                        @if (canEdit()) {
                          <button type="button" mkIconButton [label]="'pos.terminals.moveUp' | t" [disabled]="first" (click)="move(i, -1)"><mk-icon name="arrow-up" /></button>
                          <button type="button" mkIconButton [label]="'pos.terminals.moveDown' | t" [disabled]="last" (click)="move(i, 1)"><mk-icon name="arrow-down" /></button>
                          <button type="button" mkIconButton [label]="'pos.terminals.removeMethod' | t" (click)="removeMethod(i)"><mk-icon name="trash" /></button>
                        }
                      </div>
                      <div class="method-fields">
                        <mk-field [for]="'m-key-' + i" [label]="'pos.fields.methodKey' | t" [hint]="i === 0 ? ('pos.terminals.keyHint' | t) : null">
                          <input mkInput [id]="'m-key-' + i" formControlName="key" dir="ltr" autocomplete="off" maxlength="30" />
                        </mk-field>
                        <mk-field [for]="'m-ar-' + i" [label]="'pos.fields.nameAr' | t" [control]="group.controls.nameAr" required>
                          <input mkInput [id]="'m-ar-' + i" formControlName="nameAr" dir="rtl" lang="ar" />
                        </mk-field>
                        <mk-field [for]="'m-en-' + i" [label]="'pos.fields.nameEn' | t">
                          <input mkInput [id]="'m-en-' + i" formControlName="nameEn" dir="ltr" lang="en" />
                        </mk-field>
                        <mk-field [for]="'m-acc-' + i" [label]="'pos.fields.account' | t" [hint]="'pos.terminals.accountHint.' + group.controls.kind.value | t">
                          @if (group.controls.kind.value === 'Cash') {
                            <mk-treasury-account-picker [inputId]="'m-acc-' + i" [value]="value().cashBoxId" readonly />
                          } @else {
                            <mk-treasury-account-picker [inputId]="'m-acc-' + i" formControlName="treasuryAccountId" [kind]="group.controls.kind.value === 'Card' ? 'BankAccount' : null" [companyId]="companyId()" />
                          }
                        </mk-field>
                        <mk-switch class="active" formControlName="isActive" [label]="'common.active' | t" />
                      </div>
                      @for (p of rowProblems()[i] ?? []; track p.code) {
                        <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ 'pos.validation.' + p.code | t }}</p>
                      }
                    </li>
                  }
                </ol>
                @if (listProblem()) {
                  <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ 'pos.validation.oneCash' | t }}</p>
                }
              </section>

              @if (terminal(); as t) {
                <section class="panel" aria-labelledby="t-devices">
                  <div class="panel-head">
                    <h2 id="t-devices"><mk-icon name="tablet-smartphone" [size]="18" />{{ 'pos.devices.title' | t }}</h2>
                  </div>
                  <mk-pos-register-note [terminalCode]="t.code" />
                  <mk-data-grid
                    gridId="pos.terminal.devices"
                    [rows]="devices()"
                    [columns]="deviceColumns()"
                    [savedFilters]="null"
                    [searchable]="false"
                    [rowActions]="deviceActions"
                    [emptyTitle]="'pos.devices.empty' | t"
                    [emptyMessage]="'pos.devices.emptyHint' | t"
                    (rowClick)="openDevice($event)"
                  >
                    <ng-template mkCell="health" let-row><mk-pos-device-health [device]="$any(row)" /></ng-template>
                    <ng-template mkCell="etaState" let-row><mk-pos-eta-state [state]="$any(row).etaState" /></ng-template>
                    <ng-template mkCell="pendingReceipts" let-row>
                      @if ($any(row).pendingReceipts > 0) {
                        <span class="pending" [attr.data-tone]="pendingTone($any(row))"><bdi dir="ltr" class="mk-num">{{ $any(row).pendingReceipts }}</bdi></span>
                      } @else {
                        <span class="muted"><bdi dir="ltr" class="mk-num">0</bdi></span>
                      }
                    </ng-template>
                    <ng-template mkCell="lastContact" let-row>
                      @if (contact($any(row)); as at) {
                        <span [title]="at | mkDate: 'datetime'">{{ at | mkDate: 'relative' }}</span>
                      } @else {
                        <span class="muted">{{ 'pos.devices.neverSeen' | t }}</span>
                      }
                    </ng-template>
                  </mk-data-grid>
                </section>
              }
            </mk-form-layout>
          </form>
          <mk-save-bar [visible]="canEdit() && (isNew() || dirty.count() > 0 || status() !== 'idle')" [dirty]="dirty.count()" [status]="status()" [error]="saveError()" [failures]="failures()" [saveLabel]="isNew() ? ('common.create' | t) : null" (save)="save()" (discard)="discard()" />
        </ng-template>
      </mk-state-switcher>
    </mk-page>

    <mk-pos-revoke-dialog [(visible)]="revoking" [device]="revokeTarget()" (revoked)="deviceChanged()" />
  `,
  styles: `
    .banner { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: var(--mk-field-radius); font: var(--mk-body-m); }
    .banner span { flex: 1; }
    .banner.danger { background: var(--mk-danger); color: var(--mk-on-danger); }
    .switch { display: grid; gap: 2px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .panel { display: grid; gap: 12px; padding: 16px 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); min-inline-size: 0; }
    :host-context([data-density='desktop']) .panel { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .panel-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
    .panel-head h2 { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .panel-head h2 mk-icon { color: var(--mk-primary); }
    .row { display: flex; flex-wrap: wrap; gap: 8px; }
    .methods { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
    .method { display: grid; gap: 10px; padding: 12px; border-radius: var(--mk-field-radius); border: 1px solid var(--mk-outline-variant); background: var(--mk-surface-container-low, var(--mk-card)); }
    .method.inactive { opacity: 0.72; }
    .method-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
    .order { display: inline-grid; place-items: center; inline-size: 28px; block-size: 28px; border-radius: 50%; background: var(--mk-secondary-container); color: var(--mk-on-secondary-container); font: var(--mk-label-l); }
    .spacer { flex: 1; }
    .method-fields { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(190px, 100%), 1fr)); align-items: end; }
    .method-fields .active { align-self: center; }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
    .muted { color: var(--mk-on-surface-variant); }
    .pending { font-weight: 600; }
    .pending[data-tone='attention'] { color: var(--mk-tertiary); }
    .pending[data-tone='warning'], .pending[data-tone='danger'] { color: var(--mk-error); }
  `,
})
export class TerminalFormPage implements OnInit, HasUnsavedChanges {
  private readonly api = inject(PosApi);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly lookups = inject(Lookups);
  private readonly names = inject(PosNames);
  private readonly fb = inject(FormBuilder);

  readonly id = input<string | null>(null);
  protected readonly terminal = signal<TerminalDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly loaded = signal(false);
  protected readonly conflict = signal(false);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly failures = signal(0);
  protected readonly accounts = signal<readonly TreasuryAccountDto[]>([]);
  protected readonly revoking = signal(false);
  protected readonly revokeTarget = signal<PosDeviceDto | null>(null);
  /** Shows the tenders' problems once a save was tried (and from then on, live). */
  private readonly tried = signal(false);

  protected readonly form = this.fb.nonNullable.group({
    code: ['', [Validators.required, Validators.maxLength(10), Validators.pattern(TERMINAL_CODE)]],
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', Validators.maxLength(200)],
    branchId: [null as string | null, Validators.required],
    warehouseId: [null as string | null, Validators.required],
    cashBoxId: [null as string | null, Validators.required],
    requiresTrustedDevice: [false],
    oneShiftAtATime: [true],
    isActive: [true],
    notes: ['', Validators.maxLength(500)],
    paymentMethods: this.fb.array<MethodGroup>([]),
  });
  protected readonly dirty = dirtyCounter(this.form);
  protected get methods(): FormArray<MethodGroup> {
    return this.form.controls.paymentMethods;
  }

  /** The form's value as a signal (the pickers' filters, the live tender check). */
  protected readonly value = toSignal(
    this.form.valueChanges.pipe(
      startWith(null),
      map(() => this.form.getRawValue()),
    ),
    { initialValue: this.form.getRawValue() },
  );

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly canEdit = computed(() => this.session.can(this.isNew() ? 'pos.terminals.create' : 'pos.terminals.edit', POS_MODULE));
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.loaded() ? 'content' : 'loading'));
  protected readonly title = computed(() => {
    const t = this.terminal();
    return t ? `${t.code} · ${this.i18n.name(t)}` : this.i18n.t('pos.terminals.new');
  });
  protected readonly codeLocked = computed(() => (this.terminal()?.devices.length ?? 0) > 0);
  protected readonly codeHint = computed(() => (this.codeLocked() ? this.i18n.t('pos.terminals.codeLocked') : this.i18n.t('pos.terminals.codeHint')));
  protected readonly companyId = computed(() => this.branches.branches().find((b) => b.id === this.value().branchId)?.companyId ?? null);
  protected readonly branchOptions = computed(() => this.branches.activeBranches().map((b) => ({ value: b.id, label: this.i18n.name(b), hint: b.code })));
  protected readonly kindOptions = computed(() => KINDS.map((value) => ({ value, label: this.i18n.t(`pos.paymentKind.${value}`) })));

  protected readonly problems = computed<MethodProblem[]>(() => {
    const kinds = new Map(this.accounts().map((a) => [a.id, a.kind as string]));
    return methodProblems(this.drafts(this.value().paymentMethods as MethodDraft[]), (id) => kinds.get(id) ?? null);
  });
  protected readonly rowProblems = computed(() => {
    if (!this.tried()) return {} as Record<number, MethodProblem[]>;
    const rows: Record<number, MethodProblem[]> = {};
    for (const p of this.problems()) if (p.index !== null) (rows[p.index] ??= []).push(p);
    return rows;
  });
  protected readonly listProblem = computed(() => this.tried() && this.problems().some((p) => p.index === null));

  protected readonly devices = computed(() => (this.terminal()?.devices ?? []).map((d) => ({ ...d, health: '', lastContact: lastContact(d) })));
  protected readonly deviceColumns = computed<GridColumn<PosDeviceDto & { health: string; lastContact: string | null }>[]>(() => [
    { field: 'code', headerKey: 'pos.fields.code', ltr: true, sortable: true, mobile: 'title', width: '120px' },
    { field: 'name', headerKey: 'pos.fields.name', sortable: true, mobile: 'subtitle' },
    { field: 'health', headerKey: 'pos.devices.health', type: 'custom', mobile: 'status', width: '150px' },
    { field: 'lastContact', headerKey: 'pos.devices.lastContact', type: 'custom', sortable: true, width: '160px' },
    { field: 'pendingReceipts', headerKey: 'pos.devices.pending', type: 'custom', align: 'end', sortable: true, width: '120px' },
    { field: 'etaState', headerKey: 'pos.devices.etaState', type: 'custom', width: '140px', mobile: 'meta' },
    { field: 'etaSerial', headerKey: 'pos.devices.etaSerial', ltr: true, hidden: true, width: '200px' },
    { field: 'registeredAt', headerKey: 'pos.devices.registeredAt', type: 'date', sortable: true, width: '130px' },
  ]);

  constructor() {
    warnBeforeUnload(() => this.hasUnsavedChanges());
    this.form.controls.branchId.valueChanges.subscribe((branchId) => {
      // The warehouse is one of the branch's: a new branch clears one of another branch.
      const warehouse = this.form.controls.warehouseId;
      if (warehouse.value && branchId) {
        void this.lookups.warehouses(null).then(
          (list) => {
            const w = list.find((x) => x.id === warehouse.value);
            if (w && w.branchId !== branchId) warehouse.setValue(null);
          },
          () => undefined,
        );
      }
      const company = this.branches.branches().find((b) => b.id === branchId)?.companyId ?? null;
      void this.lookups.treasuryAccounts(company).then((list) => this.accounts.set(list), () => undefined);
    });
  }

  ngOnInit(): void {
    void this.load();
  }

  hasUnsavedChanges = (): boolean => this.canEdit() && this.dirty.count() > 0;

  protected async load(): Promise<void> {
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      if (!this.isNew()) {
        this.apply(await this.api.terminal(this.id()!));
      } else {
        this.form.reset({ branchId: this.branches.branch()?.id ?? null, oneShiftAtATime: true, isActive: true });
        this.setMethods(defaultMethods());
        this.dirty.markPristine();
      }
      if (!this.canEdit()) this.form.disable();
      this.loaded.set(true);
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private apply(t: TerminalDto): void {
    this.terminal.set(t);
    this.form.reset({
      code: t.code,
      nameAr: t.nameAr,
      nameEn: t.nameEn === t.nameAr ? '' : t.nameEn,
      branchId: t.branchId,
      warehouseId: t.warehouseId,
      cashBoxId: t.cashBoxId,
      requiresTrustedDevice: t.requiresTrustedDevice,
      oneShiftAtATime: t.oneShiftAtATime,
      isActive: t.isActive,
      notes: t.notes ?? '',
    });
    this.setMethods(t.paymentMethods.map(fromDto));
    if (t.devices.length) this.form.controls.code.disable();
    else this.form.controls.code.enable();
    if (!this.canEdit()) this.form.disable();
    this.tried.set(false);
    this.dirty.markPristine();
    void this.names.loadUsers(t.devices.map((d) => d.registeredBy));
  }

  private methodGroup(m: MethodDraft): MethodGroup {
    return this.fb.nonNullable.group({
      key: [m.key],
      kind: [m.kind],
      nameAr: [m.nameAr, [Validators.required, Validators.maxLength(100)]],
      nameEn: [m.nameEn, Validators.maxLength(100)],
      treasuryAccountId: [m.treasuryAccountId],
      isActive: [m.isActive],
    });
  }

  private setMethods(list: readonly MethodDraft[]): void {
    const array = this.methods;
    array.clear({ emitEvent: false });
    for (const m of list) array.push(this.methodGroup(m), { emitEvent: false });
    array.updateValueAndValidity();
  }

  private drafts(raw: readonly MethodDraft[] | undefined): MethodDraft[] {
    return (raw ?? []).map((m) => ({ key: m.key ?? '', kind: m.kind, nameAr: m.nameAr ?? '', nameEn: m.nameEn ?? '', treasuryAccountId: m.treasuryAccountId ?? null, isActive: !!m.isActive }));
  }

  protected upperCode(): void {
    const control = this.form.controls.code;
    const upper = control.value.toUpperCase();
    if (upper !== control.value) control.setValue(upper);
  }

  protected addMethod(kind: PosPaymentKind): void {
    const existing = this.drafts(this.methods.getRawValue() as MethodDraft[]);
    const key = nextMethodKey(existing, kind);
    const names = kind === 'Card' ? { nameAr: 'بطاقة', nameEn: 'Card' } : { nameAr: '', nameEn: '' };
    this.methods.push(this.methodGroup({ key, kind, ...names, treasuryAccountId: null, isActive: true }));
    setTimeout(() => document.getElementById(`m-${kind === 'Card' ? 'acc' : 'ar'}-${this.methods.length - 1}`)?.focus());
  }

  protected removeMethod(index: number): void {
    this.methods.removeAt(index);
  }

  protected move(index: number, by: -1 | 1): void {
    const target = index + by;
    if (target < 0 || target >= this.methods.length) return;
    const control = this.methods.at(index);
    this.methods.removeAt(index, { emitEvent: false });
    this.methods.insert(target, control);
  }

  protected discard(): void {
    const t = this.terminal();
    if (t) this.apply(t);
    else void this.router.navigateByUrl('/pos/terminals');
    this.saveError.set(null);
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    this.tried.set(true);
    if (this.form.invalid || this.problems().length) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      return;
    }
    const v = this.form.getRawValue();
    const body = {
      code: terminalCode(v.code),
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim() || null,
      branchId: v.branchId ?? '',
      warehouseId: v.warehouseId ?? '',
      cashBoxId: v.cashBoxId ?? '',
      paymentMethods: methodBodies(this.drafts(v.paymentMethods as MethodDraft[]), v.cashBoxId ?? ''),
      requiresTrustedDevice: v.requiresTrustedDevice,
      oneShiftAtATime: v.oneShiftAtATime,
      isActive: v.isActive,
      notes: v.notes.trim() || null,
      rowVersion: this.terminal()?.rowVersion ?? null,
    };
    this.status.set('loading');
    try {
      const saved = this.isNew() ? await this.api.createTerminal(body) : await this.api.updateTerminal(this.id()!, body);
      void this.names.loadTerminals(true);
      this.status.set('success');
      setTimeout(() => this.status.set('idle'), 1200);
      if (this.isNew()) {
        this.dirty.markPristine();
        this.notify.success('pos.terminals.created', { code: saved.code });
        await this.router.navigate(['/pos/terminals', saved.id], { replaceUrl: true });
        this.apply(saved);
      } else {
        this.apply(saved);
        this.notify.success('pos.terminals.saved', { code: saved.code });
      }
    } catch (failure) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      const code = ApiError.from(failure).code;
      if (code === 'CONCURRENCY_CONFLICT') this.conflict.set(true);
      if (code === 'POS_DUPLICATE_CODE') {
        this.form.controls.code.setErrors({ server: code });
        this.form.controls.code.markAsTouched();
        return;
      }
      if (!applyServerErrors(this.form, failure)) this.saveError.set(this.errors.describe(failure));
    }
  }

  protected async remove(): Promise<void> {
    const t = this.terminal();
    if (!t || !(await this.confirm.ask({ titleKey: 'pos.terminals.deleteTitle', messageKey: 'pos.terminals.deleteMessage', params: { code: t.code }, acceptKey: 'common.delete', danger: true }))) return;
    try {
      await this.api.deleteTerminal(t.id);
      void this.names.loadTerminals(true);
      this.dirty.markPristine();
      this.notify.success('pos.terminals.deleted', { code: t.code });
      await this.router.navigateByUrl('/pos/terminals');
    } catch (failure) {
      // A terminal that opened shifts stays (its shifts and receipts name it): POS_TERMINAL_IN_USE says to make it inactive instead.
      this.notify.error(failure);
    }
  }

  // ---- Devices -------------------------------------------------------------------------------

  protected contact(d: PosDeviceDto): string | null {
    return lastContact(d);
  }

  protected pendingTone(d: PosDeviceDto): string {
    return d.oldestPendingIssuedAt ? levelTone(deadlineFromIssue(d.oldestPendingIssuedAt, Date.now()).level) : 'neutral';
  }

  protected readonly deviceActions = (d: PosDeviceDto): MenuItem[] => {
    const items: MenuItem[] = [{ label: this.i18n.t('pos.devices.open'), icon: 'external-link', command: () => this.openDevice(d) }];
    if (this.session.can('pos.terminals.edit', POS_MODULE) && !d.revokedAt) {
      if (d.etaState === 'Pending') items.push({ label: this.i18n.t('pos.devices.activateEta'), icon: 'verified', command: () => void this.activate(d) });
      items.push({ label: this.i18n.t('pos.devices.revoke'), icon: 'ban', danger: true, command: () => this.askRevoke(d) });
    }
    return items;
  };

  protected openDevice(d: PosDeviceDto): void {
    void this.router.navigate(['/pos/devices', d.id]);
  }

  private askRevoke(d: PosDeviceDto): void {
    this.revokeTarget.set(d);
    this.revoking.set(true);
  }

  private async activate(d: PosDeviceDto): Promise<void> {
    if (!(await this.confirm.ask({ titleKey: 'pos.devices.activateTitle', messageKey: 'pos.devices.activateMessage', params: { code: d.code, serial: d.etaSerial }, acceptKey: 'pos.devices.activateEta' }))) return;
    try {
      await this.api.activateDeviceEta(d.id);
      this.notify.success('pos.devices.activated', { code: d.code });
      await this.deviceChanged();
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  protected async deviceChanged(): Promise<void> {
    const t = this.terminal();
    if (!t) return;
    try {
      const fresh = await this.api.terminal(t.id);
      // Keep what the user typed: only the devices (and the row version) change.
      this.terminal.set({ ...fresh });
      void this.names.loadTerminals(true);
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}

function fromDto(m: PaymentMethodDto): MethodDraft {
  return { key: m.key, kind: m.kind, nameAr: m.nameAr, nameEn: m.nameEn === m.nameAr ? '' : m.nameEn, treasuryAccountId: m.kind === 'Cash' ? null : m.treasuryAccountId, isActive: m.isActive };
}
