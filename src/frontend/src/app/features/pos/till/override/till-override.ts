import { ChangeDetectionStrategy, Component, Injectable, computed, inject, signal } from '@angular/core';
import { isApiError } from '../../../../core/api/api-error';
import { PosApi } from '../../../../core/api/api-pos';
import { AmountPipe, TranslatePipe } from '../../../../core/i18n/pipes';
import { MkButton } from '../../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../../shared/ui/dialog';
import { Icon } from '../../../../shared/ui/icon/icon';
import { MkInput } from '../../../../shared/ui/input';
import { TillConnectivity } from '../data/till-connectivity';
import { TillDevice } from '../data/till-device';
import { TillSession } from '../data/till-session';
import type { OverrideAction, OverrideGrant } from '../sale/cart';
import { TillContext } from '../state/till-context';

interface OverrideRequest {
  action: OverrideAction;
  amount: number | null;
  resolve: (grant: OverrideGrant | null) => void;
}

/**
 * A supervisor's approval at the till (ADR 0015 §6): the supervisor picks their name (holders of `sensitive.posOverride` in the branch
 * with a PIN) and types their PIN. Online it is checked first (`POST /api/pos/device/supervisor/verify` with the action and the amount);
 * offline it is attached unverified (the server checks it at the sync, flags `overrideUnverified` when wrong). The PIN is never stored
 * anywhere but in the item that carries it.
 */
@Injectable({ providedIn: 'root' })
export class TillOverride {
  readonly pending = signal<OverrideRequest | null>(null);

  /** Asks a supervisor; null when cancelled. */
  request(action: OverrideAction, amount: number | null = null): Promise<OverrideGrant | null> {
    this.pending()?.resolve(null);
    return new Promise((resolve) => this.pending.set({ action, amount, resolve }));
  }

  answer(grant: OverrideGrant | null): void {
    const pending = this.pending();
    this.pending.set(null);
    pending?.resolve(grant);
  }
}

@Component({
  selector: 'mk-till-override',
  imports: [MkDialog, MkDialogFooter, MkButton, MkInput, Icon, TranslatePipe, AmountPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (request(); as r) {
      <mk-dialog [visible]="true" [header]="'pos.till.override.title' | t" width="28rem" [dismissable]="!busy()" (closed)="cancel()">
        <p class="why">
          @switch (r.action) {
            @case ('discount') {
              {{ 'pos.till.override.discount' | t: { percent: r.amount ?? 0, limit: limit() ?? 0 } }}
            }
            @case ('cashOut') {
              {{ 'pos.till.override.cashOut' | t: { amount: (r.amount | mkAmount: ctx.currency()), limit: (payout() | mkAmount: ctx.currency()) } }}
            }
            @default {
              {{ 'pos.till.override.return' | t }}
            }
          }
        </p>
        @if (supervisors().length === 0) {
          <p class="empty" role="status"><mk-icon name="info-circle" [size]="18" />{{ 'pos.till.override.none' | t }}</p>
        } @else {
          <div class="who" role="radiogroup" [attr.aria-label]="'pos.till.override.who' | t">
            @for (s of supervisors(); track s.userId) {
              <button
                type="button"
                class="person till-choice"
                role="radio"
                [attr.aria-checked]="chosen() === s.userId"
                [class.is-on]="chosen() === s.userId"
                (click)="chosen.set(s.userId)"
              >
                <mk-icon name="shield-check" [size]="18" />
                <span dir="auto">{{ s.displayName }}</span>
              </button>
            }
          </div>
          <label class="mk-field">
            <span class="mk-field__label">{{ 'pos.till.override.pin' | t }}</span>
            <input
              mkInput
              id="till-override-pin"
              type="password"
              inputmode="numeric"
              autocomplete="off"
              maxlength="8"
              dir="ltr"
              [value]="pin()"
              (input)="onPin($event)"
              (keydown.enter)="approve()"
            />
          </label>
          @if (!online()) {
            <p class="note"><mk-icon name="wifi-off" [size]="16" />{{ 'pos.till.override.offline' | t }}</p>
          }
          @if (error()) {
            <p class="error" role="alert">{{ error()! | t }}</p>
          }
        }
        <ng-container mkDialogFooter>
          <button mkButton="text" type="button" (click)="cancel()">{{ 'common.cancel' | t }}</button>
          <button mkButton="filled" type="button" [loading]="busy()" [disabled]="!ready()" (click)="approve()">{{ 'pos.till.override.approve' | t }}</button>
        </ng-container>
      </mk-dialog>
    }
  `,
  styles: `
    .why { margin: 0 0 12px; font: var(--mk-body-l); }
    .who { display: grid; grid-template-columns: repeat(auto-fill, minmax(10rem, 1fr)); gap: 8px; margin-block-end: 16px; }
    .person {
      display: flex; align-items: center; gap: 8px; min-block-size: 48px; padding: 8px 12px; border-radius: var(--mk-card-radius);
      border: 1px solid var(--mk-outline-variant); background: var(--mk-surface-container-low); cursor: pointer; font: var(--mk-title-s);
      color: var(--mk-on-surface); text-align: start; transition: transform var(--mk-fast) var(--mk-ease-spring);
    }
    .person:active { transform: scale(0.97); }
    .person:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    @media (prefers-reduced-motion: reduce) { .person:active { transform: none; opacity: 0.8; } }
    .person.is-on { border-color: var(--mk-primary); background: var(--mk-primary-container); color: var(--mk-on-primary-container); }
    .empty, .note { display: flex; align-items: center; gap: 8px; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .error { color: var(--mk-error); font: var(--mk-body-m); margin: 8px 0 0; }
    input { letter-spacing: 0; font-size: 1.25rem; }
  `,
})
export class TillOverrideDialog {
  private readonly service = inject(TillOverride);
  private readonly api = inject(PosApi);
  private readonly device = inject(TillDevice);
  private readonly session = inject(TillSession);
  private readonly connectivity = inject(TillConnectivity);
  protected readonly ctx = inject(TillContext);

  protected readonly request = this.service.pending;
  protected readonly chosen = signal<string | null>(null);
  protected readonly pin = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly online = this.connectivity.online;
  protected readonly supervisors = computed(() => this.ctx.config()?.supervisors ?? []);
  protected readonly limit = computed(() => this.ctx.cashier()?.maxDiscountPercent ?? null);
  protected readonly payout = computed(() => this.ctx.cashier()?.cashPayoutLimit ?? 0);
  protected readonly ready = computed(() => !!this.chosen() && /^\d{4,8}$/.test(this.pin()) && !this.busy());

  protected onPin(event: Event): void {
    const input = event.target as HTMLInputElement;
    const digits = input.value.replace(/\D/g, '').slice(0, 8);
    if (digits !== input.value) input.value = digits;
    this.pin.set(digits);
  }

  protected cancel(): void {
    if (this.busy()) return;
    this.reset();
    this.service.answer(null);
  }

  protected async approve(): Promise<void> {
    const request = this.request();
    const supervisorId = this.chosen();
    if (!request || !supervisorId || !this.ready()) return;
    const supervisorName = this.supervisors().find((s) => s.userId === supervisorId)?.displayName ?? '';
    const pin = this.pin();
    const grant: OverrideGrant = { supervisorId, supervisorName, pin, action: request.action, amount: request.amount, verified: false };
    this.error.set(null);
    if (!this.connectivity.online() || !(await this.session.ensureOnline())) {
      this.finish(grant);
      return;
    }
    this.busy.set(true);
    try {
      const answer = await this.api.verifySupervisor(this.device.credentials(), { supervisorId, pin, action: request.action, amount: request.amount });
      this.connectivity.reportSuccess();
      if (answer.valid) {
        this.finish({ ...grant, verified: true });
      } else {
        this.pin.set('');
        this.error.set(`pos.till.override.reasons.${['inactive', 'pin', 'permission', 'branch', 'limit'].includes(answer.reason ?? '') ? answer.reason : 'pin'}`);
      }
    } catch (error) {
      this.connectivity.reportFailure(error);
      if (isApiError(error) && error.status !== 0) {
        this.error.set('pos.till.override.failed');
      } else {
        // The network dropped: attached unverified, checked at the sync.
        this.finish(grant);
      }
    } finally {
      this.busy.set(false);
    }
  }

  private finish(grant: OverrideGrant): void {
    this.reset();
    this.service.answer(grant);
  }

  private reset(): void {
    this.chosen.set(null);
    this.pin.set('');
    this.error.set(null);
  }
}
