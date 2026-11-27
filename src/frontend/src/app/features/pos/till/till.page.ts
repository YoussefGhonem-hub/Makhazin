import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { MkButton } from '../../../shared/ui/button';
import { Icon } from '../../../shared/ui/icon/icon';
import { Skeleton } from '../../../shared/ui/skeleton';
import { TillRegisterDevice, TillRevoked } from './device/device-screens';
import { isTillError } from './data/till-env';
import { TillRuntime } from './data/till-runtime';
import { TillHelpDialog } from './help/help-dialog';
import { TillOverrideDialog } from './override/till-override';
import { TillReceiptDialog, TillReceiptsDialog } from './receipt/receipt-dialogs';
import { TillPrintHost } from './receipt/till-printer';
import { TillWorkspace } from './sale/workspace';
import { TillQueuePanel } from './status/queue-panel';
import { TillTopBar } from './status/top-bar';
import { TillContext } from './state/till-context';
import { TillReceipts } from './state/till-receipts';
import { TillShift } from './state/till-shift';

/**
 * The cashier's till (P13, DESIGN §10.3), full screen at /pos/till (till.routes.ts holds its guards). It starts the till's data layer
 * (`TillRuntime`: the tenant's database, the device, the stored snapshot and queue — an offline start needs nothing more) and shows:
 * starting (skeleton) → register this device (online, `pos.terminals` Edit) · no snapshot yet (retry) · blocked device (its queue
 * drains) · error (retry) · ready: the counter (sale/workspace.ts). The top bar, the queue panel, the supervisor's approval and the
 * print layer are always there.
 *
 * Layout of the folder: `data/` and `engine/` (the data layer and the ported server rules), `sale/` (cart rules, sync items, e-receipt,
 * the counter's components), `payment/`, `receipt/` (the till's receipt copy, 80 mm view, ZATCA QR, printing), `returns/`, `shift/`,
 * `customer/`, `override/`, `status/` (top bar, queue, banners), `help/`, `device/`, `state/` (the screen's services).
 *
 * Progress (P13 till UI, 2026-11-28): done — pure rules and services with their Vitest specs, every screen, `pos.till` translations,
 * icons, the e2e mocks (mocks/pos.ts, till section), the `pos till` Playwright block and its till-*.png baselines (8 projects); tsc,
 * lint, the pos unit suite and the build are clean. ngsw-config.json already prefetches what an offline start needs (no change).
 */
@Component({
  selector: 'mk-till-page',
  imports: [
    TranslatePipe,
    MkButton,
    Icon,
    Skeleton,
    TillTopBar,
    TillWorkspace,
    TillRegisterDevice,
    TillRevoked,
    TillQueuePanel,
    TillOverrideDialog,
    TillPrintHost,
    TillHelpDialog,
    TillReceiptDialog,
    TillReceiptsDialog,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-till-top-bar />
    <main class="main" [attr.aria-busy]="busy() || null">
      @switch (state()) {
        @case ('ready') {
          <mk-till-workspace class="fill" />
        }
        @case ('needsDevice') {
          <mk-till-register (registered)="start()" />
        }
        @case ('revoked') {
          <mk-till-revoked (forgotten)="start()" />
        }
        @case ('needsSnapshot') {
          <section class="status mk-enter" role="alert">
            <span class="disc"><mk-icon name="cloud-off" [size]="32" /></span>
            <h1>{{ 'pos.till.start.noSnapshot' | t }}</h1>
            <p>{{ 'pos.till.start.noSnapshotHint' | t }}</p>
            <button mkButton="filled" type="button" (click)="start()"><mk-icon name="refresh" [size]="18" />{{ 'common.retry' | t }}</button>
          </section>
        }
        @case ('error') {
          <section class="status mk-enter" role="alert">
            <span class="disc is-error"><mk-icon name="exclamation-triangle" [size]="32" /></span>
            <h1>{{ 'pos.till.start.error' | t }}</h1>
            <p>{{ errorText() }}</p>
            <button mkButton="filled" type="button" (click)="start()"><mk-icon name="refresh" [size]="18" />{{ 'common.retry' | t }}</button>
          </section>
        }
        @default {
          <div class="loading" aria-hidden="true">
            <div class="col">
              <mk-skeleton height="56px" radius="16px" />
              <div class="cards">
                @for (i of [1, 2, 3, 4, 5, 6]; track i) {
                  <mk-skeleton height="96px" radius="18px" />
                }
              </div>
            </div>
            <mk-skeleton class="side" height="100%" radius="20px" />
          </div>
        }
      }
    </main>
    <mk-till-queue-panel />
    <mk-till-override />
    <mk-till-help-dialog />
    @if (state() !== 'ready') {
      <mk-till-receipts-dialog />
      <mk-till-receipt-dialog />
    }
    <mk-till-print-host />
  `,
  styles: `
    :host { display: grid; grid-template-rows: auto 1fr; block-size: 100dvh; background: var(--mk-surface); color: var(--mk-on-surface); --mk-notch: var(--mk-surface); }
    .main { min-block-size: 0; overflow: auto; display: grid; }
    .fill { block-size: 100%; }
    .status { align-self: center; justify-self: center; inline-size: min(100% - 32px, 30rem); display: grid; gap: 12px; justify-items: center; text-align: center; padding: 24px; }
    .status h1 { margin: 0; font: var(--mk-headline-s); }
    .status p { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-l); }
    .disc { display: grid; place-items: center; inline-size: 64px; block-size: 64px; border-radius: 50%; background: var(--mk-surface-container-high); color: var(--mk-on-surface-variant); }
    .disc.is-error { background: var(--mk-danger); color: var(--mk-on-danger); }
    .loading { display: grid; grid-template-columns: 1fr 24rem; gap: 16px; padding: 24px 16px; }
    .col { display: grid; gap: 12px; align-content: start; }
    .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(9.5rem, 1fr)); gap: 8px; }
    @media (max-width: 899px) { .loading { grid-template-columns: 1fr; } .side { display: none; } }
  `,
})
export class TillPage {
  private readonly runtime = inject(TillRuntime);
  private readonly ctx = inject(TillContext);
  private readonly shift = inject(TillShift);
  private readonly receipts = inject(TillReceipts);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);
  private readonly loaded = signal(false);

  protected readonly state = computed(() => {
    const state = this.runtime.state();
    // The screen's own stores load right after the data layer's.
    return (state === 'ready' || state === 'revoked') && !this.loaded() ? 'starting' : state;
  });
  protected readonly busy = computed(() => this.state() === 'starting' || this.state() === 'idle');
  protected readonly errorText = computed(() => {
    const error = this.runtime.error();
    return isTillError(error) ? this.i18n.t(`pos.till.start.errors.${error.code}`) : this.errors.describe(error);
  });

  constructor() {
    void this.start();
    this.ctx.startTicking();
    inject(DestroyRef).onDestroy(() => this.ctx.stopTicking());
    // A snapshot (the bootstrap, each delta) may bring the device's open shift: resumed when the till has none of its own.
    effect(() => {
      const open = this.ctx.config()?.openShift;
      if (this.loaded()) untracked(() => void this.shift.reconcile(open));
    });
  }

  async start(): Promise<void> {
    this.loaded.set(false);
    const state = await this.runtime.start();
    if (state === 'ready' || state === 'revoked' || state === 'needsDevice' || state === 'needsSnapshot') {
      await Promise.all([this.shift.load(), this.receipts.load()]);
      await this.shift.reconcile(this.ctx.config()?.openShift);
    }
    this.loaded.set(true);
  }
}
