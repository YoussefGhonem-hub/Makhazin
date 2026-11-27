import { ChangeDetectionStrategy, Component, effect, inject, input, model, output, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { PosApi } from '../../../core/api/api-pos';
import type { PosDeviceDto } from '../../../core/api/api-pos.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { MkButton } from '../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';

/** A `datetime-local` value (the user's clock) as an ISO instant, or null. Pure. */
export function localToIso(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Blocks a device (`POST /api/pos/devices/{id}/revoke`, ADR 0015 §3): its key stops working at once for the bootstrap and everything online,
 * while what it made before the cut-off (`acceptUntil`, the revocation time by default) still syncs and posts, flagged; what it made after is
 * refused. Its ETA POS serial is deactivated and never reused.
 */
@Component({
  selector: 'mk-pos-revoke-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, Field, Icon, MkInput],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'pos.devices.revokeTitle' | t: { code: device()?.code ?? '' }" width="34rem" role="alertdialog">
      <form id="pos-revoke" class="form" [formGroup]="form" (ngSubmit)="revoke()" novalidate>
        <p class="lead">{{ 'pos.devices.revokeHint' | t }}</p>
        <ul class="points">
          <li><mk-icon name="lock" [size]="16" />{{ 'pos.devices.revokeNow' | t }}</li>
          <li><mk-icon name="cloud-upload" [size]="16" />{{ 'pos.devices.revokeQueue' | t }}</li>
          <li><mk-icon name="qrcode" [size]="16" />{{ 'pos.devices.revokeEta' | t }}</li>
        </ul>
        @if (device()?.pendingReceipts) {
          <p class="warn" role="note"><mk-icon name="exclamation-triangle" [size]="16" />{{ 'pos.devices.revokePending' | t: { count: device()!.pendingReceipts } }}</p>
        }
        <mk-field for="revoke-reason" [label]="'pos.devices.reason' | t" [control]="form.controls.reason" required>
          <textarea mkInput autosize id="revoke-reason" formControlName="reason" rows="2" dir="auto" [placeholder]="'pos.devices.reasonPlaceholder' | t"></textarea>
        </mk-field>
        <mk-field for="revoke-until" [label]="'pos.devices.acceptUntil' | t" [hint]="'pos.devices.acceptUntilHint' | t">
          <input mkInput id="revoke-until" type="datetime-local" formControlName="acceptUntil" dir="ltr" />
        </mk-field>
        @if (error()) {
          <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="pos-revoke" mkButton="danger" [loading]="saving()"><mk-icon name="ban" />{{ 'pos.devices.revoke' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .lead { margin: 0; font: var(--mk-body-m); }
    .points { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .points li { display: flex; align-items: flex-start; gap: 8px; }
    .points mk-icon { flex: none; margin-block-start: 2px; color: var(--mk-primary); }
    .warn { display: flex; align-items: flex-start; gap: 8px; margin: 0; padding: 10px 12px; border-radius: var(--mk-field-radius); background: var(--mk-tertiary-container); color: var(--mk-on-tertiary-container); font: var(--mk-body-m); }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class RevokeDialog {
  private readonly api = inject(PosApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);

  readonly visible = model(false);
  readonly device = input<PosDeviceDto | null>(null);
  readonly revoked = output<PosDeviceDto>();

  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly form = inject(FormBuilder).nonNullable.group({
    reason: ['', [Validators.required, Validators.maxLength(500)]],
    acceptUntil: [''],
  });

  constructor() {
    effect(() => {
      if (this.visible()) {
        this.form.reset({ reason: '', acceptUntil: '' });
        this.error.set(null);
      }
    });
  }

  protected async revoke(): Promise<void> {
    const device = this.device();
    if (!device) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    this.saving.set(true);
    this.error.set(null);
    try {
      const saved = await this.api.revokeDevice(device.id, { reason: v.reason.trim(), acceptUntil: localToIso(v.acceptUntil) });
      this.visible.set(false);
      this.notify.success('pos.devices.revoked', { code: device.code });
      this.revoked.emit(saved);
    } catch (failure) {
      if (!applyServerErrors(this.form, failure)) this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }
}
