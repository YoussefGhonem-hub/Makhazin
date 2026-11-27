import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { TreasuryApi } from '../../core/api/api-treasury';
import { ImportsApi } from '../../core/api/api-workspace';
import { ErrorMessages } from '../../core/errors/error-messages';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { saveBlob } from '../../shared/data-grid/saved-filters';
import { TreasuryAccountPicker } from '../../shared/pickers';
import { MkButton } from '../../shared/ui/button';
import { MkFileDrop, RejectedFile } from '../../shared/ui/file-drop';
import { Field } from '../../shared/ui/form/field';
import { FormSection } from '../../shared/ui/form/form-layout';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { MkNumberInput } from '../../shared/ui/number-input';
import { Page } from '../../shared/ui/page';

/** Excel or CSV, as banks export them; 10 MB like the import engine. */
export const STATEMENT_ACCEPT = '.xlsx,.csv';
const MAX_BYTES = 10 * 1024 * 1024;

/**
 * A bank statement into a bank account (SPEC §8.4): the account, the closing balance printed on the statement and its
 * reference, then the Excel or CSV file. The columns are matched, checked and imported in the shared import wizard,
 * which this hands the uploaded file to.
 */
@Component({
  selector: 'mk-statement-import-page',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe, Page, FormSection, Field, MkInput, MkNumberInput, MkFileDrop, MkButton, Icon, TreasuryAccountPicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'treasury.statements.importTitle' | t" [subtitle]="'treasury.statements.importHint' | t" width="narrow">
      <button mkActions type="button" mkButton="outlined" (click)="template()"><mk-icon name="download" />{{ 'treasury.statements.template' | t }}</button>
      <form class="form" [formGroup]="form" novalidate (ngSubmit)="$event.preventDefault()">
        <mk-form-section [title]="'treasury.statements.which' | t">
          <mk-field for="s-bank" [label]="'treasury.cheques.bankAccount' | t" [control]="form.controls.bankAccountId" required>
            <mk-treasury-account-picker inputId="s-bank" formControlName="bankAccountId" kind="BankAccount" />
          </mk-field>
          <mk-field for="s-closing" [label]="'treasury.statements.closing' | t" [hint]="'treasury.statements.closingHint' | t" [control]="form.controls.closingBalance">
            <mk-number-input inputId="s-closing" formControlName="closingBalance" [fractionDigits]="2" [minFractionDigits]="2" />
          </mk-field>
          <mk-field for="s-ref" [label]="'treasury.statements.reference' | t" [control]="form.controls.reference">
            <input mkInput id="s-ref" formControlName="reference" dir="ltr" autocomplete="off" />
          </mk-field>
        </mk-form-section>
        <mk-form-section [title]="'treasury.statements.file' | t" [description]="'treasury.statements.fileHint' | t" [columns]="1">
          <mk-file-drop [accept]="accept" [maxSize]="maxBytes" icon="file-up" [disabled]="busy()" [label]="'treasury.statements.drop' | t" (files)="upload($event)" (rejected)="rejected($event)" />
          @if (problem(); as message) {
            <p class="error" role="alert">{{ message }}</p>
          }
          @if (busy()) {
            <p class="muted" role="status">{{ 'treasury.statements.uploading' | t }}</p>
          }
        </mk-form-section>
        @if (bank(); as id) {
          <a mkButton="text" [routerLink]="['/treasury/accounts', id]" [queryParams]="{ tab: 'bank' }"><mk-icon name="arrow-left" />{{ 'treasury.statements.backToBank' | t }}</a>
        }
      </form>
    </mk-page>
  `,
  styles: `
    .form { display: grid; gap: 16px; justify-items: stretch; }
    .error { margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
    .muted { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
  `,
})
export class StatementImportPage {
  private readonly api = inject(TreasuryApi);
  private readonly imports = inject(ImportsApi);
  private readonly router = inject(Router);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);

  /** Query parameter: the bank account. */
  readonly bank = input<string | null>(null);

  protected readonly accept = STATEMENT_ACCEPT;
  protected readonly maxBytes = MAX_BYTES;
  protected readonly busy = signal(false);
  protected readonly problem = signal<string | null>(null);
  protected readonly form = new FormGroup({
    bankAccountId: new FormControl<string | null>(null, [Validators.required]),
    closingBalance: new FormControl<number | null>(null),
    reference: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(100)] }),
  });

  constructor() {
    effect(() => {
      const bank = this.bank();
      untracked(() => {
        if (bank && !this.form.controls.bankAccountId.value) this.form.controls.bankAccountId.setValue(bank);
      });
    });
  }

  protected rejected(files: RejectedFile[]): void {
    this.problem.set(this.i18n.t(files[0]?.reason === 'size' ? 'imports.tooBig' : 'treasury.statements.wrongType'));
  }

  protected async upload(files: File[]): Promise<void> {
    const file = files[0];
    if (!file || this.busy()) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.problem.set(this.i18n.t('treasury.statements.chooseBank'));
      return;
    }
    const v = this.form.getRawValue();
    this.problem.set(null);
    this.busy.set(true);
    try {
      const job = await this.api.uploadStatement(file, { bankAccountId: v.bankAccountId!, closingBalance: v.closingBalance, reference: v.reference.trim() || null });
      // The shared wizard picks the job up: matching the columns, the check and the import.
      await this.router.navigate(['/imports', 'tr.bankStatement'], { queryParams: { job: job.id } });
    } catch (failure) {
      this.problem.set(this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }

  protected async template(): Promise<void> {
    try {
      const file = await this.imports.template('tr.bankStatement', this.i18n.locale());
      saveBlob(file.blob, file.fileName ?? 'bank-statement.xlsx');
    } catch (failure) {
      this.problem.set(this.errors.describe(failure));
    }
  }

}
