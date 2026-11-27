import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { isApiError } from '../../core/api/api-error';
import { TreasuryApi } from '../../core/api/api-treasury';
import type { TreasuryAccountDto, TreasuryAccountKind } from '../../core/api/api-treasury.types';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { CustomFields } from '../../shared/document/custom-fields';
import { HasUnsavedChanges, warnBeforeUnload } from '../../shared/forms/unsaved-changes';
import { Lookups } from '../../shared/lookups/lookups';
import { AccountPicker, CurrencyPicker, UserPicker } from '../../shared/pickers';
import { MkButton, MkIconButton } from '../../shared/ui/button';
import { MkCheckbox } from '../../shared/ui/checkbox';
import { Field } from '../../shared/ui/form/field';
import { EnterNext, FormLayout, FormSection } from '../../shared/ui/form/form-layout';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { MkNumberInput } from '../../shared/ui/number-input';
import type { SelectOption } from '../../shared/ui/options';
import { Page } from '../../shared/ui/page';
import { MkRadioGroup } from '../../shared/ui/radio';
import { SaveBar } from '../../shared/ui/save-bar';
import { MkSelect } from '../../shared/ui/select';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';
import type { SubmitStatus } from '../../shared/ui/submit-button';
import { MkSwitch } from '../../shared/ui/switch';
import { dirtyCounter } from '../../shared/util/loadable';
import { accountForm, accountRequest, accountUserForm, duplicateUsers, fillAccountForm } from './account-model';

/**
 * A cash box or bank account (ADR 0008): its ledger account (an asset leaf no other box posts to), branch and currency,
 * whether it may go below zero, the bank's details, and who may receive into it, pay from it (up to what limit) or keep
 * it. The company, currency and ledger account stay once it has movements.
 */
@Component({
  selector: 'mk-treasury-account-form-page',
  imports: [
    ReactiveFormsModule,
    TranslatePipe,
    Page,
    FormLayout,
    FormSection,
    Field,
    EnterNext,
    MkInput,
    MkNumberInput,
    MkSelect,
    MkRadioGroup,
    MkSwitch,
    MkCheckbox,
    MkButton,
    MkIconButton,
    Icon,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    AccountPicker,
    CurrencyPicker,
    UserPicker,
    CustomFields,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()" width="narrow">
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading">
          <div class="skeleton" aria-hidden="true"><mk-skeleton height="220px" radius="18px" /><mk-skeleton height="160px" radius="18px" /></div>
        </ng-template>
        <ng-template mkState="content">
          <form [formGroup]="form" (ngSubmit)="save()" mkEnterNext novalidate>
            @if (conflict()) {
              <div class="banner" role="alert">
                <mk-icon name="exclamation-triangle" [size]="18" /><span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
                <button type="button" mkButton="text" size="sm" (click)="load()">{{ 'common.reload' | t }}</button>
              </div>
            }
            <mk-form-layout>
              <mk-form-section [title]="'treasury.account.main' | t">
                @if (isNew()) {
                  <mk-field class="wide" for="a-kind" [label]="'treasury.accounts.kind' | t">
                    <mk-radio-group inputId="a-kind" formControlName="kind" appearance="segmented" [options]="kinds()" />
                  </mk-field>
                }
                <mk-field for="a-name-ar" [label]="'treasury.account.nameAr' | t" [control]="form.controls.nameAr" required>
                  <input mkInput id="a-name-ar" formControlName="nameAr" dir="rtl" autocomplete="off" />
                </mk-field>
                <mk-field for="a-name-en" [label]="'treasury.account.nameEn' | t" [control]="form.controls.nameEn">
                  <input mkInput id="a-name-en" formControlName="nameEn" dir="ltr" autocomplete="off" />
                </mk-field>
                <mk-field for="a-code" [label]="'treasury.account.code' | t" [hint]="isNew() ? ('treasury.account.codeHint' | t) : null" [control]="form.controls.code">
                  <input mkInput id="a-code" formControlName="code" dir="ltr" autocomplete="off" />
                </mk-field>
                <mk-field for="a-branch" [label]="'treasury.documents.branch' | t" [control]="form.controls.branchId" required>
                  <mk-select inputId="a-branch" formControlName="branchId" [options]="branchOptions()" />
                </mk-field>
                <mk-field for="a-currency" [label]="'treasury.voucher.currency' | t" [hint]="'treasury.account.currencyHint' | t" [control]="form.controls.currencyCode">
                  <mk-currency-picker inputId="a-currency" formControlName="currencyCode" />
                </mk-field>
                <mk-field for="a-gl" [label]="'treasury.account.glAccount' | t" [hint]="'treasury.account.glHint' | t" [control]="form.controls.glAccountId" required>
                  <mk-account-picker inputId="a-gl" formControlName="glAccountId" [companyId]="companyId()" [types]="assetTypes" noControl />
                </mk-field>
                <mk-field for="a-negative" [label]="'treasury.account.negative' | t" [hint]="'treasury.account.negativeHint' | t">
                  <mk-switch inputId="a-negative" formControlName="allowNegativeBalance" [label]="(form.controls.allowNegativeBalance.value ? 'common.yes' : 'common.no') | t" />
                </mk-field>
                <mk-field for="a-active" [label]="'common.status' | t">
                  <mk-switch inputId="a-active" formControlName="isActive" [label]="(form.controls.isActive.value ? 'common.active' : 'common.inactive') | t" />
                </mk-field>
              </mk-form-section>

              @if (isBank()) {
                <mk-form-section [title]="'treasury.account.bank' | t">
                  <mk-field for="a-bank" [label]="'treasury.account.bankName' | t" [control]="form.controls.bankName">
                    <input mkInput id="a-bank" formControlName="bankName" dir="auto" autocomplete="off" />
                  </mk-field>
                  <mk-field for="a-bank-branch" [label]="'treasury.account.bankBranch' | t" [control]="form.controls.bankBranch">
                    <input mkInput id="a-bank-branch" formControlName="bankBranch" dir="auto" autocomplete="off" />
                  </mk-field>
                  <mk-field for="a-number" [label]="'treasury.account.accountNumber' | t" [control]="form.controls.accountNumber">
                    <input mkInput id="a-number" formControlName="accountNumber" dir="ltr" inputmode="numeric" autocomplete="off" />
                  </mk-field>
                  <mk-field for="a-iban" label="IBAN" [control]="form.controls.iban">
                    <input mkInput id="a-iban" formControlName="iban" dir="ltr" autocomplete="off" />
                  </mk-field>
                  <mk-field for="a-swift" label="SWIFT / BIC" [control]="form.controls.swiftCode">
                    <input mkInput id="a-swift" formControlName="swiftCode" dir="ltr" autocomplete="off" />
                  </mk-field>
                </mk-form-section>
              }

              <mk-form-section [title]="'treasury.account.users' | t" [description]="'treasury.account.usersHint' | t" [columns]="1">
                <div class="users" formArrayName="users">
                  @for (user of form.controls.users.controls; track user; let i = $index) {
                    <div class="user" [formGroupName]="i" [class.twice]="twice().includes(i)">
                      <mk-field [for]="'u-' + i" [label]="'treasury.account.user' | t" [control]="user.controls.userId" required>
                        <mk-user-picker [inputId]="'u-' + i" formControlName="userId" />
                      </mk-field>
                      @if (twice().includes(i)) {
                        <p class="error" role="alert">{{ 'treasury.validation.DUPLICATE_USER' | t }}</p>
                      }
                      <div class="rights">
                        <mk-checkbox formControlName="canReceive" [label]="'treasury.account.canReceive' | t" />
                        <mk-checkbox formControlName="canPay" [label]="'treasury.account.canPay' | t" />
                        <mk-checkbox formControlName="isCustodian" [label]="'treasury.account.isCustodian' | t" />
                      </div>
                      @if (user.controls.canPay.value) {
                        <mk-field [for]="'u-limit-' + i" [label]="'treasury.account.paymentLimit' | t" [hint]="'treasury.account.paymentLimitHint' | t" [control]="user.controls.paymentLimit">
                          <mk-number-input [inputId]="'u-limit-' + i" formControlName="paymentLimit" [min]="0" [fractionDigits]="2" />
                        </mk-field>
                      }
                      <button type="button" class="remove" mkIconButton [label]="'treasury.account.removeUser' | t" (click)="removeUser(i)"><mk-icon name="trash" /></button>
                    </div>
                  } @empty {
                    <p class="muted">{{ 'treasury.account.noUsers' | t }}</p>
                  }
                  <button type="button" mkButton="text" (click)="addUser()"><mk-icon name="user-plus" />{{ 'treasury.account.addUser' | t }}</button>
                </div>
              </mk-form-section>

              <mk-form-section [title]="'treasury.documents.notes' | t" [columns]="1">
                <mk-field for="a-notes" [label]="'treasury.documents.notes' | t" [control]="form.controls.notes">
                  <textarea mkInput autosize id="a-notes" formControlName="notes" rows="2" dir="auto"></textarea>
                </mk-field>
                <mk-custom-fields #customFields entityType="tr.account" [entityId]="account()?.id ?? null" />
              </mk-form-section>
            </mk-form-layout>
          </form>
        </ng-template>
      </mk-state-switcher>
    </mk-page>
    <mk-save-bar
      [visible]="state() === 'content' && (isNew() || dirty.count() > 0 || status() !== 'idle')"
      [dirty]="dirty.count()"
      [status]="status()"
      [error]="saveError()"
      [failures]="failures()"
      [saveLabel]="isNew() ? ('common.create' | t) : null"
      (save)="save()"
      (discard)="discard()"
    />
  `,
  styles: `
    .skeleton { display: grid; gap: 16px; }
    .banner { display: flex; align-items: center; gap: 10px; margin-block-end: 12px; padding: 10px 14px; border-radius: var(--mk-field-radius); background: var(--mk-danger); color: var(--mk-on-danger); font: var(--mk-body-m); }
    .banner span { flex: 1; }
    .users { display: grid; gap: 12px; justify-items: start; }
    .user { position: relative; display: grid; gap: 10px; inline-size: 100%; padding: 14px 48px 14px 14px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-card-radius); }
    :host-context([dir='rtl']) .user { padding: 14px 14px 14px 48px; }
    .user.twice { border-color: var(--mk-error); }
    .rights { display: flex; flex-wrap: wrap; gap: 8px 20px; }
    .remove { position: absolute; inset-block-start: 8px; inset-inline-end: 8px; }
    .error { margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
    .muted { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
  `,
})
export class TreasuryAccountFormPage implements HasUnsavedChanges {
  private readonly api = inject(TreasuryApi);
  private readonly lookups = inject(Lookups);
  private readonly router = inject(Router);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  private readonly customFields = viewChild<CustomFields>('customFields');

  readonly id = input<string | null>(null);
  /** Query parameter of a new account: `CashBox` or `BankAccount`. */
  readonly kind = input<string | null>(null);

  protected readonly assetTypes = ['Asset'] as const;
  protected readonly isNew = computed(() => !this.id());
  protected readonly account = signal<TreasuryAccountDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.isNew() || this.account() ? 'content' : 'loading'));
  protected readonly conflict = signal(false);
  protected readonly form = accountForm();
  protected readonly dirty = dirtyCounter(this.form);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly saveError = signal<string | null>(null);
  private readonly tick = signal(0);
  private saved = false;

  private readonly value = computed(() => (this.tick(), this.form.getRawValue()));
  protected readonly isBank = computed(() => this.value().kind === 'BankAccount');
  protected readonly twice = computed(() => duplicateUsers(this.value().users));
  protected readonly title = computed(() => {
    const account = this.account();
    if (account) return this.i18n.name(account);
    return this.i18n.t(`treasury.accounts.new.${this.value().kind}`);
  });
  protected readonly kinds = computed(() => (['CashBox', 'BankAccount'] as const).map((value) => ({ value, label: this.i18n.t(`treasury.kinds.${value}`) })));
  protected readonly branchOptions = computed<SelectOption<string>[]>(() =>
    this.branches
      .branches()
      .filter((b) => b.isActive || b.id === this.account()?.branchId)
      .map((b) => ({ value: b.id, label: this.i18n.name(b), hint: b.code })),
  );
  protected readonly companyId = computed(() => {
    const branch = this.branches.branches().find((b) => b.id === this.value().branchId);
    return branch?.companyId ?? this.account()?.companyId ?? this.branches.company()?.id ?? null;
  });

  constructor() {
    warnBeforeUnload(() => this.hasUnsavedChanges());
    this.form.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
    effect(() => {
      const id = this.id();
      untracked(() => (id ? void this.load() : this.startNew()));
    });
  }

  hasUnsavedChanges(): boolean {
    return !this.saved && this.dirty.count() > 0;
  }

  private startNew(): void {
    this.account.set(null);
    const kind: TreasuryAccountKind = this.kind() === 'BankAccount' ? 'BankAccount' : 'CashBox';
    this.form.controls.users.clear({ emitEvent: false });
    this.form.reset({ kind, branchId: this.branches.branch()?.id ?? null, currencyCode: this.branches.company()?.baseCurrency ?? null, isActive: true, allowNegativeBalance: false });
    this.dirty.markPristine();
    this.tick.update((n) => n + 1);
  }

  protected async load(): Promise<void> {
    const id = this.id();
    if (!id) return;
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      this.apply(await this.api.account(id));
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private apply(account: TreasuryAccountDto): void {
    this.account.set(account);
    fillAccountForm(this.form, account);
    this.dirty.markPristine();
    this.tick.update((n) => n + 1);
  }

  protected addUser(): void {
    this.form.controls.users.push(accountUserForm());
    this.form.controls.users.markAsDirty();
    const index = this.form.controls.users.length - 1;
    setTimeout(() => document.getElementById(`u-${index}`)?.focus());
  }

  protected removeUser(index: number): void {
    this.form.controls.users.removeAt(index);
    this.form.controls.users.markAsDirty();
  }

  protected discard(): void {
    this.saveError.set(null);
    const account = this.account();
    if (account) this.apply(account);
    else {
      this.saved = true;
      void this.router.navigateByUrl('/treasury/accounts');
    }
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    const fieldsOk = this.customFields()?.validate() ?? true;
    if (this.form.invalid || !fieldsOk || this.twice().length) {
      this.form.markAllAsTouched();
      this.tick.update((n) => n + 1);
      this.failures.update((n) => n + 1);
      this.saveError.set(this.i18n.t(this.twice().length ? 'treasury.validation.DUPLICATE_USER' : 'errors.VALIDATION_FAILED'));
      setTimeout(() => document.querySelector<HTMLElement>('mk-treasury-account-form-page .mk-field--invalid')?.scrollIntoView({ block: 'center' }));
      return;
    }
    this.status.set('loading');
    this.conflict.set(false);
    try {
      const current = this.account();
      const body = accountRequest(this.form, current?.rowVersion ?? null);
      const saved = current ? await this.api.updateAccount(current.id, body) : await this.api.createAccount(body);
      const fields = await (this.customFields()?.save(saved.id) ?? Promise.resolve(true));
      this.lookups.invalidate('treasury');
      this.status.set('success');
      setTimeout(() => this.status.set('idle'), 900);
      this.apply(saved);
      if (!fields) return;
      this.saved = true;
      this.notify.success(current ? 'treasury.account.saved' : 'treasury.account.created', { name: this.i18n.name(saved) });
      await this.router.navigate(['/treasury/accounts', saved.id], { replaceUrl: true });
    } catch (failure) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      if (isApiError(failure, 'CONCURRENCY_CONFLICT')) {
        this.conflict.set(true);
        return;
      }
      const onFields = applyServerErrors(this.form, failure);
      this.saveError.set(onFields ? this.i18n.t('errors.VALIDATION_FAILED') : this.errors.describe(failure));
    }
  }

}
