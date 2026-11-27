import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { PartnersApi } from '../../core/api/api-partners';
import type { PartnerStatementDto } from '../../core/api/api-partners.types';
import type { PrintTemplateDto } from '../../core/api/api-types';
import { PrintApi } from '../../core/api/api-workspace';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { emailListValidator, splitEmails } from '../../shared/document/email-dialog';
import { templateOptions } from '../../shared/document/print-dialog';
import { MkButton } from '../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../shared/ui/dialog';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { MkSelect } from '../../shared/ui/select';

/** The print template type of statements (Settings → Print templates). */
export const STATEMENT_PRINTABLE = 'bp.statement';

/** Emails the statement on screen as a PDF (the partner's address filled in); the partner's timeline records it. */
@Component({
  selector: 'mk-statement-email-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkInput, MkSelect, Field, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'partners.statement.emailTitle' | t" width="34rem">
      <form id="statement-email-form" class="form" [formGroup]="form" (ngSubmit)="send()" novalidate>
        <mk-field for="statement-to" [label]="'email.to' | t" [hint]="'email.toHint' | t" [control]="form.controls.recipients" required>
          <input mkInput id="statement-to" formControlName="recipients" type="text" inputmode="email" autocomplete="email" dir="ltr" />
        </mk-field>
        <mk-field for="statement-cc" [label]="'email.cc' | t" [control]="form.controls.cc">
          <input mkInput id="statement-cc" formControlName="cc" type="text" inputmode="email" dir="ltr" />
        </mk-field>
        <mk-field for="statement-subject" [label]="'email.subject' | t" [hint]="'email.subjectHint' | t" [control]="form.controls.subject">
          <input mkInput id="statement-subject" formControlName="subject" dir="auto" />
        </mk-field>
        <mk-field for="statement-message" [label]="'email.message' | t" [control]="form.controls.message">
          <textarea mkInput autosize id="statement-message" formControlName="message" rows="3" dir="auto"></textarea>
        </mk-field>
        @if (templates().length > 1) {
          <mk-field for="statement-template" [label]="'print.template' | t">
            <mk-select inputId="statement-template" formControlName="templateId" [options]="options()" />
          </mk-field>
        }
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="statement-email-form" mkButton="filled" [loading]="sending()"><mk-icon name="send" />{{ 'email.send' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class StatementEmailDialog {
  private readonly api = inject(PartnersApi);
  private readonly prints = inject(PrintApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);

  readonly visible = model(false);
  readonly statement = input.required<PartnerStatementDto>();

  protected readonly form = inject(FormBuilder).group({
    recipients: ['', [Validators.required, emailListValidator]],
    cc: ['', [emailListValidator]],
    subject: ['', [Validators.maxLength(200)]],
    message: ['', [Validators.maxLength(4000)]],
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
        this.form.reset({ recipients: this.statement().email ?? '', cc: '', subject: '', message: '', templateId: null });
        this.error.set(null);
        void this.prints.templates(STATEMENT_PRINTABLE).then(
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
    if (this.sending()) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    const s = this.statement();
    const cc = splitEmails(v.cc ?? '');
    this.sending.set(true);
    this.error.set(null);
    try {
      await this.api.emailStatement(s.partnerId, {
        companyId: s.companyId,
        role: s.role,
        from: s.from,
        to: s.to,
        currency: s.currency,
        recipients: splitEmails(v.recipients ?? ''),
        cc: cc.length ? cc : null,
        subject: v.subject?.trim() || null,
        message: v.message?.trim() || null,
        templateId: v.templateId,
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
