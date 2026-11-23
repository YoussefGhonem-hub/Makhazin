import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, signal, untracked } from '@angular/core';
import { AbstractControl, FormBuilder, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { PrintApi } from '../../core/api/api-workspace';
import type { PrintTemplateDto } from '../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { MkButton } from '../ui/button';
import { MkDialog, MkDialogFooter } from '../ui/dialog';
import { Field } from '../ui/form/field';
import { Icon } from '../ui/icon/icon';
import { MkInput } from '../ui/input';
import { MkSelect } from '../ui/select';
import { templateOptions } from './print-dialog';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** "a@x.com, b@y.com; c@z.com" → the addresses, trimmed, without empties. */
export function splitEmails(text: string): string[] {
  return text
    .split(/[,;\s]+/)
    .map((e) => e.trim())
    .filter(Boolean);
}

/** Every address in the field is valid (empty passes; `required` is separate). */
export function emailListValidator(control: AbstractControl): ValidationErrors | null {
  const list = splitEmails(String(control.value ?? ''));
  return list.every((e) => EMAIL.test(e)) ? null : { INVALID_EMAIL: true };
}

/** Sends the document as a PDF by email (the server renders it with the chosen template). */
@Component({
  selector: 'mk-email-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkInput, MkSelect, Field, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'email.title' | t: { number: number() }" width="34rem">
      <form id="mk-email-form" class="form" [formGroup]="form" (ngSubmit)="send()" novalidate>
        <mk-field for="email-to" [label]="'email.to' | t" [hint]="'email.toHint' | t" [control]="form.controls.to" required>
          <input mkInput id="email-to" formControlName="to" type="text" inputmode="email" autocomplete="email" dir="ltr" />
        </mk-field>
        <mk-field for="email-cc" [label]="'email.cc' | t" [control]="form.controls.cc">
          <input mkInput id="email-cc" formControlName="cc" type="text" inputmode="email" dir="ltr" />
        </mk-field>
        <mk-field for="email-subject" [label]="'email.subject' | t" [hint]="'email.subjectHint' | t" [control]="form.controls.subject">
          <input mkInput id="email-subject" formControlName="subject" dir="auto" />
        </mk-field>
        <mk-field for="email-message" [label]="'email.message' | t" [control]="form.controls.message">
          <textarea mkInput autosize id="email-message" formControlName="message" rows="3" dir="auto"></textarea>
        </mk-field>
        @if (templates().length > 1) {
          <mk-field for="email-template" [label]="'print.template' | t">
            <mk-select inputId="email-template" formControlName="templateId" [options]="options()" />
          </mk-field>
        }
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="mk-email-form" mkButton="filled" [loading]="sending()"><mk-icon name="send" />{{ 'email.send' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class EmailDialog {
  private readonly api = inject(PrintApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);

  readonly visible = model(false);
  readonly typeKey = input.required<string>();
  readonly documentId = input.required<string>();
  readonly number = input('');
  /** Filled in for the customer's address when known. */
  readonly defaultTo = input<string | null>(null);

  protected readonly form = inject(FormBuilder).group({
    to: ['', [Validators.required, emailListValidator]],
    cc: ['', [emailListValidator]],
    subject: [''],
    message: [''],
    templateId: [null as string | null],
  });
  protected readonly templates = signal<PrintTemplateDto[]>([]);
  protected readonly options = computed(() => templateOptions(this.templates(), (k) => this.i18n.t(k)));
  protected readonly sending = signal(false);
  protected readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      untracked(() => {
        this.form.reset({ to: this.defaultTo() ?? '', cc: '', subject: '', message: '', templateId: null });
        this.error.set(null);
        void this.api.templates(this.typeKey()).then(
          (list) => {
            this.templates.set(list);
            this.form.controls.templateId.setValue((list.find((t) => t.isDefault) ?? list[0])?.id ?? null);
          },
          () => this.templates.set([]),
        );
      });
    });
  }

  protected async send(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const value = this.form.getRawValue();
    const cc = splitEmails(value.cc ?? '');
    this.sending.set(true);
    this.error.set(null);
    try {
      await this.api.email(this.typeKey(), this.documentId(), {
        to: splitEmails(value.to ?? ''),
        cc: cc.length ? cc : null,
        subject: value.subject?.trim() || null,
        message: value.message?.trim() || null,
        templateId: value.templateId,
      });
      this.notify.success('email.sent');
      this.visible.set(false);
    } catch (failure) {
      if (!applyServerErrors(this.form, failure)) this.error.set(this.errors.describe(failure));
    } finally {
      this.sending.set(false);
    }
  }
}
