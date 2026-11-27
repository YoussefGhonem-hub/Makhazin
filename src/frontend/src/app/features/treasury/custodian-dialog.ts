import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { TreasuryApi } from '../../core/api/api-treasury';
import type { CustodianDto } from '../../core/api/api-treasury.types';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { UserPicker } from '../../shared/pickers';
import { MkButton } from '../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../shared/ui/dialog';
import { Field } from '../../shared/ui/form/field';
import { MkInput } from '../../shared/ui/input';
import type { SelectOption } from '../../shared/ui/options';
import { MkSelect } from '../../shared/ui/select';
import { MkSwitch } from '../../shared/ui/switch';
import { TreasuryLookups } from './treasury-lookups';

/** An employee who holds custody (cash advances): code, names, branch, the app user if they have one, and contact. */
@Component({
  selector: 'mk-custodian-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, Field, MkInput, MkSelect, MkSwitch, MkButton, UserPicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="(custodian() ? 'treasury.custodians.edit' : 'treasury.custodians.new') | t" width="34rem">
      <form id="custodian-form" class="form" [formGroup]="form" (ngSubmit)="save()" novalidate>
        <mk-field for="cu-name-ar" [label]="'treasury.account.nameAr' | t" [control]="form.controls.nameAr" required>
          <input mkInput id="cu-name-ar" formControlName="nameAr" dir="rtl" autocomplete="off" />
        </mk-field>
        <mk-field for="cu-name-en" [label]="'treasury.account.nameEn' | t" [control]="form.controls.nameEn">
          <input mkInput id="cu-name-en" formControlName="nameEn" dir="ltr" autocomplete="off" />
        </mk-field>
        <mk-field for="cu-code" [label]="'treasury.account.code' | t" [hint]="custodian() ? null : ('treasury.account.codeHint' | t)" [control]="form.controls.code">
          <input mkInput id="cu-code" formControlName="code" dir="ltr" autocomplete="off" />
        </mk-field>
        <mk-field for="cu-branch" [label]="'treasury.documents.branch' | t" [control]="form.controls.branchId">
          <mk-select inputId="cu-branch" formControlName="branchId" [options]="branchOptions()" clearable />
        </mk-field>
        <mk-field for="cu-user" [label]="'treasury.custodians.user' | t" [hint]="'treasury.custodians.userHint' | t" [control]="form.controls.userId">
          <mk-user-picker inputId="cu-user" formControlName="userId" clearable />
        </mk-field>
        <mk-field for="cu-job" [label]="'treasury.custodians.jobTitle' | t" [control]="form.controls.jobTitle">
          <input mkInput id="cu-job" formControlName="jobTitle" dir="auto" autocomplete="off" />
        </mk-field>
        <mk-field for="cu-phone" [label]="'treasury.custodians.phone' | t" [control]="form.controls.phone">
          <input mkInput id="cu-phone" formControlName="phone" dir="ltr" inputmode="tel" autocomplete="off" />
        </mk-field>
        <mk-field for="cu-active" [label]="'common.status' | t">
          <mk-switch inputId="cu-active" formControlName="isActive" [label]="(form.controls.isActive.value ? 'common.active' : 'common.inactive') | t" />
        </mk-field>
        <mk-field for="cu-notes" [label]="'treasury.documents.notes' | t" [control]="form.controls.notes">
          <input mkInput id="cu-notes" formControlName="notes" dir="auto" />
        </mk-field>
        @if (error(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="custodian-form" mkButton="filled" [loading]="busy()">{{ (custodian() ? 'common.save' : 'common.create') | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .error { margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class CustodianDialog {
  private readonly api = inject(TreasuryApi);
  private readonly treasury = inject(TreasuryLookups);
  private readonly errors = inject(ErrorMessages);
  private readonly branches = inject(BranchContext);
  private readonly i18n = inject(I18n);

  readonly visible = model(false);
  /** The employee to edit; null adds one. */
  readonly custodian = input<CustodianDto | null>(null);
  readonly companyId = input<string | null>(null);
  readonly saved = output<CustodianDto>();

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly form = new FormGroup({
    code: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(20)] }),
    nameAr: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(200)] }),
    nameEn: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(200)] }),
    branchId: new FormControl<string | null>(null),
    userId: new FormControl<string | null>(null),
    jobTitle: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(100)] }),
    phone: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(30)] }),
    isActive: new FormControl(true, { nonNullable: true }),
    notes: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(500)] }),
  });
  private readonly company = computed(() => this.custodian()?.companyId ?? this.companyId() ?? this.branches.company()?.id ?? null);
  protected readonly branchOptions = computed<SelectOption<string>[]>(() =>
    this.branches
      .activeBranches()
      .filter((b) => !this.company() || b.companyId === this.company())
      .map((b) => ({ value: b.id, label: this.i18n.name(b), hint: b.code })),
  );

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      const c = this.custodian();
      untracked(() => {
        this.error.set(null);
        this.form.reset({
          code: c?.code ?? '',
          nameAr: c?.nameAr ?? '',
          nameEn: c?.nameEn ?? '',
          branchId: c?.branchId ?? this.branches.branch()?.id ?? null,
          userId: c?.userId ?? null,
          jobTitle: c?.jobTitle ?? '',
          phone: c?.phone ?? '',
          isActive: c?.isActive ?? true,
          notes: c?.notes ?? '',
        });
      });
    });
  }

  protected async save(): Promise<void> {
    const companyId = this.company();
    if (this.busy() || !companyId) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    const current = this.custodian();
    const body = {
      companyId,
      code: v.code.trim() || null,
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim() || null,
      branchId: v.branchId,
      userId: v.userId,
      jobTitle: v.jobTitle.trim() || null,
      phone: v.phone.trim() || null,
      isActive: v.isActive,
      notes: v.notes.trim() || null,
      rowVersion: current?.rowVersion ?? null,
    };
    this.busy.set(true);
    this.error.set(null);
    try {
      const saved = current ? await this.api.updateCustodian(current.id, body) : await this.api.createCustodian(body);
      this.treasury.invalidate('custodians');
      this.visible.set(false);
      this.saved.emit(saved);
    } catch (failure) {
      this.error.set(applyServerErrors(this.form, failure) ? this.i18n.t('errors.VALIDATION_FAILED') : this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }
}
