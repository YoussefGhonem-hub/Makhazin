import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { PurchasingApi } from '../../../core/api/api-purchasing';
import type { RfqDto } from '../../../core/api/api-purchasing.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { displayNumber } from '../../../shared/document/lifecycle';
import { MkButton } from '../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { SelectOption } from '../../../shared/ui/options';
import { MkSelect } from '../../../shared/ui/select';
import { PuNames } from '../shared/pu-names';

/**
 * "Send to vendors": each vendor of a released RFQ gets its own email with its own bilingual PDF
 * (no vendor sees the others). A vendor without an email address is refused by name
 * (`PU_RFQ_NO_EMAIL`); print its PDF from Print instead.
 */
@Component({
  selector: 'mk-pu-rfq-send-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkInput, MkSelect, Field, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'purchasing.rfq.send.title' | t: { number: number() }" width="36rem">
      <form id="pu-rfq-send" class="form" [formGroup]="form" (ngSubmit)="send()" novalidate>
        <p class="hint">{{ 'purchasing.rfq.send.hint' | t }}</p>
        <mk-field for="pu-send-vendors" [label]="'purchasing.rfq.vendors' | t">
          <mk-select inputId="pu-send-vendors" formControlName="vendorIds" multiple [options]="vendorOptions()" />
        </mk-field>
        <mk-field for="pu-send-subject" [label]="'email.subject' | t" [hint]="'purchasing.rfq.send.subjectHint' | t">
          <input mkInput id="pu-send-subject" formControlName="subject" dir="auto" />
        </mk-field>
        <mk-field for="pu-send-message" [label]="'email.message' | t" [hint]="'purchasing.rfq.send.messageHint' | t">
          <textarea mkInput autosize id="pu-send-message" formControlName="message" rows="3" dir="auto"></textarea>
        </mk-field>
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="pu-rfq-send" mkButton="filled" [loading]="saving()" [disabled]="form.controls.vendorIds.value.length === 0"><mk-icon name="send" />{{ 'purchasing.rfq.send.send' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class RfqSendDialog {
  private readonly api = inject(PurchasingApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly names = inject(PuNames);

  readonly visible = model(false);
  readonly rfq = input.required<RfqDto>();
  /** Sent: the timeline and the vendors' status changed. */
  readonly sent = output<void>();

  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly number = computed(() => displayNumber(this.rfq()));
  protected readonly vendorOptions = computed<SelectOption<string>[]>(() =>
    this.rfq().vendors.map((v) => ({ value: v.partnerId, label: this.names.partner(v.partnerId), hint: v.email ?? undefined, icon: 'building' })),
  );
  protected readonly form = inject(FormBuilder).nonNullable.group({ vendorIds: [[] as string[]], subject: [''], message: [''] });

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      untracked(() => {
        // Vendors that did not answer yet, by default.
        const waiting = this.rfq().vendors.filter((v) => v.status === 'Invited' || v.status === 'Sent').map((v) => v.partnerId);
        this.form.reset({ vendorIds: waiting.length ? waiting : this.rfq().vendors.map((v) => v.partnerId), subject: '', message: '' });
        this.error.set(null);
      });
    });
  }

  protected async send(): Promise<void> {
    const v = this.form.getRawValue();
    if (!v.vendorIds.length) return;
    this.saving.set(true);
    this.error.set(null);
    try {
      const result = await this.api.sendRfq(this.rfq().id, { vendorIds: v.vendorIds, subject: v.subject.trim() || null, message: v.message.trim() || null });
      this.notify.success('purchasing.rfq.send.done', { count: result.sent.length });
      this.visible.set(false);
      this.sent.emit();
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }
}
