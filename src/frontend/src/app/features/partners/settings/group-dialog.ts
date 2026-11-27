import { ChangeDetectionStrategy, Component, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { PartnersApi } from '../../../core/api/api-partners';
import type { PartnerGroupDto } from '../../../core/api/api-partners.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { MkButton } from '../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext } from '../../../shared/ui/form/form-layout';
import { MkInput } from '../../../shared/ui/input';
import { MkSwitch } from '../../../shared/ui/switch';

/** A customer or vendor group: the posting group whose receivable or payable account the posting setup names. */
@Component({
  selector: 'mk-partner-group-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkInput, MkSwitch, Field, EnterNext],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="(group() ? 'partners.groups.edit' : 'partners.groups.new') | t" width="32rem">
      <form id="partner-group-form" class="form" [formGroup]="form" (ngSubmit)="save()" mkEnterNext novalidate>
        <mk-field for="group-code" [label]="'partners.fields.code' | t" [control]="form.controls.code" required>
          <input mkInput id="group-code" formControlName="code" dir="ltr" autocomplete="off" />
        </mk-field>
        <mk-field for="group-ar" [label]="'partners.fields.nameAr' | t" [control]="form.controls.nameAr" required>
          <input mkInput id="group-ar" formControlName="nameAr" dir="rtl" lang="ar" autocomplete="off" />
        </mk-field>
        <mk-field for="group-en" [label]="'partners.fields.nameEn' | t" [control]="form.controls.nameEn" required>
          <input mkInput id="group-en" formControlName="nameEn" dir="ltr" lang="en" autocomplete="off" />
        </mk-field>
        <mk-field for="group-notes" [label]="'partners.fields.notes' | t" [control]="form.controls.notes">
          <textarea mkInput autosize id="group-notes" formControlName="notes" rows="2" dir="auto"></textarea>
        </mk-field>
        <label class="mk-check-row">
          <mk-switch inputId="group-active" formControlName="isActive" />
          {{ (form.controls.isActive.value ? 'common.active' : 'common.inactive') | t }}
        </label>
        @if (error(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="partner-group-form" mkButton="filled" [loading]="saving()">{{ 'common.save' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .error { margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class PartnerGroupDialog {
  private readonly api = inject(PartnersApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);

  readonly visible = model(false);
  /** The group to change; null makes a new one. */
  readonly group = input<PartnerGroupDto | null>(null);
  readonly saved = output<void>();

  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly form = inject(FormBuilder).nonNullable.group({
    code: ['', [Validators.required, Validators.maxLength(30)]],
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', [Validators.required, Validators.maxLength(200)]],
    notes: ['', [Validators.maxLength(500)]],
    isActive: [true],
  });

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      const g = this.group();
      untracked(() => {
        this.error.set(null);
        this.form.reset({ code: g?.code ?? '', nameAr: g?.nameAr ?? '', nameEn: g?.nameEn ?? '', notes: g?.notes ?? '', isActive: g?.isActive ?? true });
      });
    });
  }

  protected async save(): Promise<void> {
    if (this.saving()) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    const g = this.group();
    const body = { code: v.code.trim(), nameAr: v.nameAr.trim(), nameEn: v.nameEn.trim(), notes: v.notes.trim() || null, isActive: v.isActive, rowVersion: g?.rowVersion ?? null };
    this.saving.set(true);
    this.error.set(null);
    try {
      const saved = g ? await this.api.updateGroup(g.id, body) : await this.api.createGroup(body);
      this.notify.success('partners.groups.saved', { name: this.i18n.name(saved) });
      this.visible.set(false);
      this.saved.emit();
    } catch (failure) {
      if (!applyServerErrors(this.form, failure)) this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }
}
