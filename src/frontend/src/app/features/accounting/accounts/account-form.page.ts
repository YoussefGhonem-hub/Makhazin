import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AccountingApi } from '../../../core/api/api-accounting';
import type { AccountCategory, AccountDto, AccountType, CashFlowActivity, NormalBalance, SaveAccountRequest } from '../../../core/api/api-accounting.types';
import { ApiError } from '../../../core/api/api-error';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DigitsPipe, NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { CanDirective } from '../../../core/session/can.directive';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { CustomFields } from '../../../shared/document/custom-fields';
import { warnBeforeUnload } from '../../../shared/forms/unsaved-changes';
import { Lookups } from '../../../shared/lookups/lookups';
import { CurrencyPicker } from '../../../shared/pickers';
import { MkButton } from '../../../shared/ui/button';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormLayout, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { SelectOption } from '../../../shared/ui/options';
import { Page } from '../../../shared/ui/page';
import { SaveBar } from '../../../shared/ui/save-bar';
import { MkSelect } from '../../../shared/ui/select';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import type { SubmitStatus } from '../../../shared/ui/submit-button';
import { MkSwitch } from '../../../shared/ui/switch';
import { dirtyCounter } from '../../../shared/util/loadable';
import { ACCOUNTING, ACCOUNTING_ENTITIES, ACCOUNTING_MODULE } from '../accounting.access';
import { CompanyScope } from '../common/company-scope';
import { ACCOUNT_TYPES, CASH_FLOWS, CATEGORIES, defaultCashFlow, defaultCategory, defaultNormalBalance, isBalanceSheet, nextCode, pathOf, possibleParents } from './account-tree';

/**
 * An account of the chart (P5): its place in the tree, type, statement category, normal balance,
 * cash-flow activity, and the group / control / currency flags. A new account under a parent takes
 * the parent's type and category and the next free code.
 */
@Component({
  selector: 'mk-account-form-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    NamePipe,
    DigitsPipe,
    CanDirective,
    CustomFields,
    CurrencyPicker,
    EnterNext,
    Field,
    FormLayout,
    FormSection,
    Icon,
    MkButton,
    MkInput,
    MkSelect,
    MkSwitch,
    Page,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="isNew() ? ('accounting.accounts.new' | t) : (account() | mkName)" [subtitle]="account() ? (account()!.code | mkDigits) : null">
      <ng-container mkActions>
        @if (account(); as a) {
          <a *mkCan="perm(R.reports, 'view'); module: M" mkButton="outlined" routerLink="/accounting/reports/general-ledger" [queryParams]="{ accountId: a.id }"><mk-icon name="book-open" />{{ 'accounting.accounts.statement' | t }}</a>
          <button *mkCan="perm(R.accounts, 'edit'); module: M" type="button" mkButton="danger-text" (click)="remove()"><mk-icon name="trash" />{{ 'common.delete' | t }}</button>
        }
      </ng-container>
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading">
          <div class="skeleton" aria-hidden="true"><mk-skeleton height="220px" radius="18px" /><mk-skeleton height="200px" radius="18px" /></div>
        </ng-template>
        <ng-template mkState="content">
          <form [formGroup]="form" (ngSubmit)="save()" mkEnterNext novalidate>
            <mk-form-layout>
              @if (conflict()) {
                <div class="conflict" role="alert">
                  <mk-icon name="exclamation-triangle" [size]="18" />
                  <span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
                  <button type="button" mkButton="text" size="sm" (click)="load()">{{ 'common.reload' | t }}</button>
                </div>
              }
              @if (path().length) {
                <nav class="path" [attr.aria-label]="'accounting.accounts.path' | t">
                  @for (step of path(); track step.id) {
                    <a [routerLink]="['/accounting/accounts', step.id]" dir="auto"><bdi dir="ltr">{{ step.code | mkDigits }}</bdi> {{ step | mkName }}</a>
                    <mk-icon name="chevron-right" [size]="14" />
                  }
                </nav>
              }
              <mk-form-section [title]="'accounting.accounts.identity' | t">
                <mk-field for="type" [label]="'accounting.accounts.type' | t" [control]="form.controls.type" required>
                  <mk-select inputId="type" formControlName="type" [options]="typeOptions()" />
                </mk-field>
                <mk-field for="parentId" [label]="'accounting.accounts.parent' | t" [hint]="'accounting.accounts.parentHint' | t" [control]="form.controls.parentId">
                  <mk-select inputId="parentId" formControlName="parentId" filter [options]="parentOptions()" />
                </mk-field>
                <mk-field for="code" [label]="'accounting.accounts.code' | t" [hint]="'accounting.accounts.codeHint' | t" [control]="form.controls.code" patternKey="accounting.validation.ACCOUNT_CODE" required>
                  <input mkInput id="code" formControlName="code" dir="ltr" inputmode="numeric" autocomplete="off" />
                </mk-field>
                <mk-field for="isActive" [label]="'common.status' | t">
                  <label class="mk-check-row"><mk-switch inputId="isActive" formControlName="isActive" />{{ (form.controls.isActive.value ? 'common.active' : 'common.inactive') | t }}</label>
                </mk-field>
                <mk-field for="nameAr" [label]="'org.nameAr' | t" [control]="form.controls.nameAr" required>
                  <input mkInput id="nameAr" formControlName="nameAr" dir="rtl" lang="ar" />
                </mk-field>
                <mk-field for="nameEn" [label]="'org.nameEn' | t" [control]="form.controls.nameEn" required>
                  <input mkInput id="nameEn" formControlName="nameEn" dir="ltr" lang="en" />
                </mk-field>
              </mk-form-section>

              <mk-form-section [title]="'accounting.accounts.behaviour' | t" [description]="'accounting.accounts.behaviourHint' | t">
                <mk-field for="isGroup" [label]="'accounting.accounts.kind' | t" [hint]="(form.controls.isGroup.value ? 'accounting.accounts.groupHint' : 'accounting.accounts.postableHint') | t" [control]="form.controls.isGroup">
                  <label class="mk-check-row"><mk-switch inputId="isGroup" formControlName="isGroup" />{{ (form.controls.isGroup.value ? 'accounting.accounts.group' : 'accounting.accounts.postable') | t }}</label>
                </mk-field>
                <mk-field for="isControl" [label]="'accounting.accounts.control' | t" [hint]="'accounting.accounts.controlHint' | t">
                  <label class="mk-check-row"><mk-switch inputId="isControl" formControlName="isControl" />{{ (form.controls.isControl.value ? 'common.yes' : 'common.no') | t }}</label>
                </mk-field>
                <mk-field for="currencyOn" [label]="'accounting.accounts.currency' | t" [hint]="'accounting.accounts.currencyHint' | t" [control]="form.controls.currencyCode">
                  <div class="currency">
                    <label class="mk-check-row"><mk-switch inputId="currencyOn" [value]="currencyOn()" (valueChange)="setCurrencyOn($event)" [disabled]="form.disabled" />{{ 'accounting.accounts.foreign' | t }}</label>
                    @if (currencyOn()) {
                      <mk-currency-picker inputId="currencyCode" formControlName="currencyCode" [ariaLabel]="'accounting.accounts.currency' | t" />
                    }
                  </div>
                </mk-field>
                @if (account()?.systemRole; as role) {
                  <mk-field [label]="'accounting.accounts.role' | t" [hint]="'accounting.accounts.roleHint' | t">
                    <span class="value">{{ roleName(role) }}</span>
                  </mk-field>
                }
              </mk-form-section>

              <mk-form-section [title]="'accounting.accounts.statements' | t" [description]="'accounting.accounts.statementsHint' | t">
                <mk-field for="category" [label]="'accounting.accounts.category' | t" [control]="form.controls.category" required>
                  <mk-select inputId="category" formControlName="category" [options]="categoryOptions()" />
                </mk-field>
                <mk-field for="normalBalance" [label]="'accounting.accounts.normalBalance' | t" [control]="form.controls.normalBalance" required>
                  <mk-select inputId="normalBalance" formControlName="normalBalance" [options]="sideOptions()" />
                </mk-field>
                @if (balanceSheet()) {
                  <mk-field for="cashFlow" [label]="'accounting.accounts.cashFlow' | t" [hint]="'accounting.accounts.cashFlowHint' | t" [control]="form.controls.cashFlow">
                    <mk-select inputId="cashFlow" formControlName="cashFlow" [options]="cashFlowOptions()" />
                  </mk-field>
                }
                <mk-field class="wide" for="notes" [label]="'accounting.common.notes' | t" [control]="form.controls.notes">
                  <textarea mkInput autosize id="notes" formControlName="notes" rows="2" dir="auto"></textarea>
                </mk-field>
              </mk-form-section>

              <mk-custom-fields #customFields [entityType]="entityType" [entityId]="account()?.id ?? null" [readonly]="!canEdit()" />
            </mk-form-layout>

            <mk-save-bar
              [visible]="canEdit() && (isNew() || dirty.count() > 0 || status() !== 'idle')"
              [dirty]="dirty.count()"
              [status]="status()"
              [error]="saveError()"
              [failures]="failures()"
              [label]="isNew() ? ('accounting.accounts.newLabel' | t) : null"
              [saveLabel]="isNew() ? ('common.create' | t) : null"
              (save)="save()"
              (discard)="discard()"
            />
          </form>
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styles: `
    .skeleton { display: grid; gap: 16px; max-inline-size: 880px; }
    .conflict { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: var(--mk-field-radius); background: var(--mk-danger); color: var(--mk-on-danger); font: var(--mk-body-m); }
    .conflict span { flex: 1; }
    .path { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .path a { color: inherit; text-decoration: none; }
    .path a:hover { text-decoration: underline; }
    .currency { display: grid; gap: 8px; }
    .value { font: var(--mk-body); padding-block: 4px; }
  `,
})
export class AccountFormPage {
  private readonly api = inject(AccountingApi);
  private readonly lookups = inject(Lookups);
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly context = inject(BranchContext);
  private readonly scope = inject(CompanyScope);
  private readonly customFields = viewChild<CustomFields>('customFields');

  readonly id = input<string | null>(null);
  /** `?parent=`: the parent of a new account. */
  readonly parent = input<string | null>(null);

  protected readonly perm = perm;
  protected readonly R = ACCOUNTING;
  protected readonly M = ACCOUNTING_MODULE;
  protected readonly entityType = ACCOUNTING_ENTITIES.account;

  protected readonly account = signal<AccountDto | null>(null);
  protected readonly chart = signal<AccountDto[]>([]);
  private readonly ready = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly failures = signal(0);
  protected readonly currencyOn = signal(false);
  private readonly purposes = signal<Record<string, { nameAr: string; nameEn: string }>>({});
  private leaving = false;

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly canEdit = computed(() => this.session.can(perm(ACCOUNTING.accounts, this.isNew() ? 'create' : 'edit'), ACCOUNTING_MODULE));
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.ready() ? 'content' : 'loading'));

  protected readonly form = inject(FormBuilder).nonNullable.group({
    type: ['Asset' as AccountType, Validators.required],
    parentId: [null as string | null],
    code: ['', [Validators.required, Validators.maxLength(30), Validators.pattern(/^[0-9A-Za-z.-]+$/)]],
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', [Validators.required, Validators.maxLength(200)]],
    category: ['OtherCurrentAssets' as AccountCategory, Validators.required],
    normalBalance: ['Debit' as NormalBalance, Validators.required],
    cashFlow: ['Operating' as CashFlowActivity],
    isGroup: [false],
    isControl: [false],
    isActive: [true],
    currencyCode: [null as string | null],
    notes: ['', Validators.maxLength(1000)],
  });
  protected readonly dirty = dirtyCounter(this.form);
  private readonly typeValue = signal<AccountType>('Asset');

  protected readonly balanceSheet = computed(() => isBalanceSheet(this.typeValue()));
  protected readonly path = computed(() => pathOf(this.chart(), this.account()?.parentId ?? null));
  protected readonly typeOptions = computed<SelectOption<AccountType>[]>(() => ACCOUNT_TYPES.map((t) => ({ value: t, label: this.i18n.t(`accounting.type.${t}`) })));
  protected readonly categoryOptions = computed<SelectOption<AccountCategory>[]>(() => CATEGORIES[this.typeValue()].map((c) => ({ value: c, label: this.i18n.t(`accounting.category.${c}`) })));
  protected readonly sideOptions = computed<SelectOption<NormalBalance>[]>(() => [
    { value: 'Debit', label: this.i18n.t('accounting.side.debit') },
    { value: 'Credit', label: this.i18n.t('accounting.side.credit') },
  ]);
  protected readonly cashFlowOptions = computed<SelectOption<CashFlowActivity>[]>(() => CASH_FLOWS.filter((c) => c !== 'None').map((c) => ({ value: c, label: this.i18n.t(`accounting.cashFlow.${c}`) })));
  protected readonly parentOptions = computed<SelectOption<string | null>[]>(() => [
    { value: null, label: this.i18n.t('accounting.accounts.root') },
    ...possibleParents(this.chart(), this.typeValue(), this.account()?.id ?? null).map((p) => ({ value: p.id, label: this.i18n.name(p), hint: p.code })),
  ]);

  constructor() {
    warnBeforeUnload(() => this.hasUnsavedChanges());
    this.form.controls.type.valueChanges.subscribe((type) => this.onType(type));
    this.form.controls.category.valueChanges.subscribe((category) => {
      if (this.form.controls.category.dirty) this.form.controls.cashFlow.setValue(isBalanceSheet(this.typeValue()) ? defaultCashFlow(category) : 'None');
    });
    this.form.controls.parentId.valueChanges.subscribe((parentId) => this.onParent(parentId));
    effect(() => {
      this.id();
      this.scope.companyId();
      untracked(() => void this.load());
    });
    if (this.session.can(perm(ACCOUNTING.postingSetup, 'view'), ACCOUNTING_MODULE)) {
      void this.api.purposes().then(
        (list) => this.purposes.set(Object.fromEntries(list.map((p) => [p.key, p]))),
        () => undefined,
      );
    }
  }

  hasUnsavedChanges = (): boolean => !this.leaving && this.canEdit() && this.dirty.count() > 0;

  protected roleName(role: string): string {
    const purpose = this.purposes()[role];
    return purpose ? this.i18n.name(purpose) : role;
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      if (this.isNew()) {
        const companyId = this.scope.companyId();
        if (!companyId) {
          if (this.scope.unavailable()) this.loadError.set(this.i18n.t('errors.PERMISSION_DENIED'));
          return;
        }
        this.chart.set(await this.lookups.accounts(companyId));
        this.startNew();
      } else {
        const account = await this.api.account(this.id()!);
        this.chart.set(await this.api.accounts(account.companyId));
        this.apply(account);
      }
      this.ready.set(true);
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private startNew(): void {
    const parent = this.chart().find((a) => a.id === this.parent() && a.isGroup) ?? null;
    const type: AccountType = parent?.type ?? 'Asset';
    const category = parent?.category ?? defaultCategory(type);
    this.account.set(null);
    this.typeValue.set(type);
    this.currencyOn.set(false);
    this.form.reset(
      {
        type,
        parentId: parent?.id ?? null,
        code: nextCode(this.chart(), parent) ?? '',
        nameAr: '',
        nameEn: '',
        category,
        normalBalance: defaultNormalBalance(type),
        cashFlow: defaultCashFlow(category),
        isGroup: false,
        isControl: false,
        isActive: true,
        currencyCode: null,
        notes: '',
      },
      { emitEvent: false },
    );
    this.form.enable({ emitEvent: false });
    this.dirty.markPristine();
  }

  private apply(a: AccountDto): void {
    this.account.set(a);
    this.typeValue.set(a.type);
    this.currencyOn.set(!!a.currencyCode);
    this.form.reset(
      {
        type: a.type,
        parentId: a.parentId,
        code: a.code,
        nameAr: a.nameAr,
        nameEn: a.nameEn,
        category: a.category,
        normalBalance: a.normalBalance,
        cashFlow: a.cashFlow,
        isGroup: a.isGroup,
        isControl: a.isControl,
        isActive: a.isActive,
        currencyCode: a.currencyCode,
        notes: a.notes ?? '',
      },
      { emitEvent: false },
    );
    if (this.canEdit()) this.form.enable({ emitEvent: false });
    else this.form.disable({ emitEvent: false });
    this.dirty.markPristine();
  }

  /** Another type brings its own defaults, and only parents of that type. */
  private onType(type: AccountType): void {
    this.typeValue.set(type);
    const { category, normalBalance, cashFlow, parentId } = this.form.controls;
    if (!CATEGORIES[type].includes(category.value)) category.setValue(defaultCategory(type), { emitEvent: false });
    normalBalance.setValue(defaultNormalBalance(type));
    cashFlow.setValue(isBalanceSheet(type) ? defaultCashFlow(category.value) : 'None');
    const parent = this.chart().find((a) => a.id === parentId.value);
    if (parent && parent.type !== type) parentId.setValue(null);
  }

  /** A new account under another parent: the next free code there, and the parent's category. */
  private onParent(parentId: string | null): void {
    if (!this.isNew() || this.form.controls.code.dirty) return;
    const parent = this.chart().find((a) => a.id === parentId) ?? null;
    this.form.controls.code.setValue(nextCode(this.chart(), parent) ?? '');
    if (parent) this.form.controls.category.setValue(parent.category);
  }

  protected setCurrencyOn(on: boolean): void {
    this.currencyOn.set(on);
    if (!on) this.form.controls.currencyCode.setValue(null);
    this.form.controls.currencyCode.markAsDirty();
  }

  protected discard(): void {
    const a = this.account();
    if (a) this.apply(a);
    else void this.router.navigateByUrl('/accounting/accounts');
    this.saveError.set(null);
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    const fieldsOk = this.customFields()?.validate() ?? true;
    if (this.currencyOn() && !this.form.controls.currencyCode.value) this.form.controls.currencyCode.setErrors({ required: true });
    if (this.form.invalid || !fieldsOk) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      return;
    }
    const v = this.form.getRawValue();
    const current = this.account();
    const body: SaveAccountRequest = {
      companyId: current?.companyId ?? this.scope.companyId() ?? this.context.company()?.id ?? '',
      code: v.code.trim(),
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim(),
      parentId: v.parentId,
      type: v.type,
      category: v.category,
      normalBalance: v.normalBalance,
      cashFlow: isBalanceSheet(v.type) ? v.cashFlow : 'None',
      isGroup: v.isGroup,
      isControl: v.isControl,
      isActive: v.isActive,
      currencyCode: this.currencyOn() ? v.currencyCode : null,
      notes: v.notes.trim() || null,
      rowVersion: current?.rowVersion ?? null,
    };
    this.status.set('loading');
    this.conflict.set(false);
    try {
      const saved = current ? await this.api.updateAccount(current.id, body) : await this.api.createAccount(body);
      this.lookups.invalidate('accounts');
      await (this.customFields()?.save(saved.id) ?? Promise.resolve(true));
      this.status.set('success');
      setTimeout(() => this.status.set('idle'), 1000);
      if (!current) {
        this.notify.success('accounting.accounts.created', { name: this.i18n.name(saved) });
        this.leaving = true;
        await this.router.navigate(['/accounting/accounts', saved.id], { replaceUrl: true });
        this.leaving = false;
      } else {
        this.apply(saved);
        this.notify.success('accounting.accounts.saved');
      }
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      if (ApiError.from(error).code === 'CONCURRENCY_CONFLICT') this.conflict.set(true);
      else if (ApiError.from(error).code === 'DUPLICATE_CODE') {
        this.form.controls.code.setErrors({ server: 'DUPLICATE_CODE' });
        this.form.controls.code.markAsTouched();
        this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      } else if (applyServerErrors(this.form, error)) this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      else this.saveError.set(this.errors.describe(error));
    }
  }

  protected async remove(): Promise<void> {
    const a = this.account();
    if (!a) return;
    const ok = await this.confirm.ask({ titleKey: 'accounting.accounts.deleteTitle', messageKey: 'accounting.accounts.deleteText', params: { name: `${a.code} · ${this.i18n.name(a)}` }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.deleteAccount(a.id);
      this.lookups.invalidate('accounts');
      this.leaving = true;
      this.notify.success('accounting.accounts.deleted', { name: this.i18n.name(a) });
      await this.router.navigateByUrl('/accounting/accounts');
    } catch (error) {
      this.notify.error(error);
    }
  }
}
