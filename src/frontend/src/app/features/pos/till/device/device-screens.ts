import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PosApi } from '../../../../core/api/api-pos';
import type { TerminalDto } from '../../../../core/api/api-pos.types';
import { ErrorMessages } from '../../../../core/errors/error-messages';
import { I18n } from '../../../../core/i18n/i18n.service';
import { DatePipe, TranslatePipe } from '../../../../core/i18n/pipes';
import { MkButton } from '../../../../shared/ui/button';
import { ConfirmService } from '../../../../shared/ui/confirm';
import { EmptyState } from '../../../../shared/ui/empty-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { MkInput } from '../../../../shared/ui/input';
import { Skeleton } from '../../../../shared/ui/skeleton';
import { TillDevice } from '../data/till-device';
import { isTillError } from '../data/till-env';
import { TillQueue } from '../data/till-queue';
import { TillContext } from '../state/till-context';
import { TillUi } from '../state/till-ui';

/**
 * Registers this browser as a device of a terminal (ADR 0015 §3): online, by a user with `pos.terminals` Edit. The device key the server
 * shows once is stored at once; its number series and ETA serial come with it. Without the permission it says a supervisor must
 * sign in here and register it.
 */
@Component({
  selector: 'mk-till-register',
  imports: [RouterLink, MkButton, MkInput, Icon, Skeleton, EmptyState, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card mk-enter" aria-labelledby="till-register-title">
      <span class="disc"><mk-icon name="monitor-smartphone" [size]="32" /></span>
      <h1 id="till-register-title">{{ 'pos.till.register.title' | t }}</h1>
      @if (!ctx.online()) {
        <p class="hint">{{ 'pos.till.register.offline' | t }}</p>
        <button mkButton="tonal" type="button" (click)="load()"><mk-icon name="refresh" [size]="18" />{{ 'common.retry' | t }}</button>
      } @else if (!allowed()) {
        <p class="hint">{{ 'pos.till.register.noPermission' | t }}</p>
        <a mkButton="tonal" routerLink="/pos">{{ 'pos.till.backToApp' | t }}</a>
      } @else {
        <p class="hint">{{ 'pos.till.register.hint' | t }}</p>
        @if (loading()) {
          <div class="grid" aria-busy="true">
            @for (i of [1, 2]; track i) {
              <mk-skeleton height="72px" radius="16px" />
            }
          </div>
        } @else if (loadError()) {
          <p class="error" role="alert">{{ loadError() }}</p>
          <button mkButton="tonal" type="button" (click)="load()"><mk-icon name="refresh" [size]="18" />{{ 'common.retry' | t }}</button>
        } @else if (terminals().length === 0) {
          <mk-empty-state [compact]="true" [title]="'pos.till.register.noTerminals' | t" [message]="'pos.till.register.noTerminalsHint' | t" />
        } @else {
          <div class="grid" role="radiogroup" [attr.aria-label]="'pos.till.register.terminal' | t">
            @for (t of terminals(); track t.id; let i = $index) {
              <button
                type="button"
                class="terminal mk-enter-item"
                [style.--mk-i]="i"
                role="radio"
                [attr.aria-checked]="chosen() === t.id"
                [class.is-on]="chosen() === t.id"
                (click)="chosen.set(t.id)"
              >
                <bdi dir="ltr" class="code">{{ t.code }}</bdi>
                <span class="name" dir="auto">{{ ctx.name(t) }}</span>
                <span class="small">{{ 'pos.till.register.devices' | t: { count: active(t) } }}</span>
              </button>
            }
          </div>
          <label class="mk-field">
            <span class="mk-field__label">{{ 'pos.till.register.name' | t }}</span>
            <input mkInput id="till-device-name" [value]="name()" (input)="name.set($any($event.target).value)" maxlength="100" dir="auto" />
            <span class="mk-field__hint">{{ 'pos.till.register.nameHint' | t }}</span>
          </label>
          @if (error()) {
            <p class="error" role="alert">{{ error() }}</p>
          }
          <button mkButton="filled" type="button" [loading]="busy()" [disabled]="!chosen() || !name().trim()" (click)="register()">
            <mk-icon name="check" [size]="18" />{{ 'pos.till.register.action' | t }}
          </button>
        }
      }
    </section>
  `,
  styles: `
    :host { display: grid; place-items: center; padding: 24px 16px; }
    .card { inline-size: min(100%, 36rem); display: grid; gap: 16px; justify-items: stretch; padding: 24px; border-radius: var(--mk-card-radius); background: var(--mk-surface-container-lowest); border: 1px solid var(--mk-outline-variant); }
    .disc { justify-self: center; display: grid; place-items: center; inline-size: 64px; block-size: 64px; border-radius: 50%; background: var(--mk-primary-container); color: var(--mk-on-primary-container); }
    h1 { margin: 0; text-align: center; font: var(--mk-headline-s); }
    .hint { margin: 0; text-align: center; color: var(--mk-on-surface-variant); font: var(--mk-body-l); }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr)); gap: 8px; }
    .terminal {
      display: grid; gap: 2px; min-block-size: 72px; padding: 12px 14px; border-radius: var(--mk-card-radius); border: 1px solid var(--mk-outline-variant);
      background: var(--mk-surface-container-low); color: var(--mk-on-surface); cursor: pointer; text-align: start; font: inherit;
      transition: transform var(--mk-fast) var(--mk-ease-spring);
    }
    .terminal:active { transform: scale(0.97); }
    .terminal:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    @media (prefers-reduced-motion: reduce) { .terminal:active { transform: none; opacity: 0.8; } }
    .terminal.is-on { border-color: var(--mk-primary); background: var(--mk-primary-container); color: var(--mk-on-primary-container); }
    .code { font: var(--mk-title-m); }
    .name { font: var(--mk-body-m); }
    .small { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .error { margin: 0; color: var(--mk-error); font: var(--mk-body-m); }
    button, a { justify-self: center; }
  `,
})
export class TillRegisterDevice {
  protected readonly ctx = inject(TillContext);
  private readonly api = inject(PosApi);
  private readonly device = inject(TillDevice);
  private readonly errors = inject(ErrorMessages);

  readonly registered = output<void>();

  protected readonly terminals = signal<TerminalDto[]>([]);
  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly chosen = signal<string | null>(null);
  protected readonly name = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly allowed = computed(() => this.ctx.can('pos.terminals.edit'));

  constructor() {
    void this.device.describe().then((d) => this.name() || this.name.set(d.posModelFramework.slice(0, 100)));
    void this.load();
  }

  protected active(t: TerminalDto): number {
    return t.devices.filter((d) => !d.revokedAt).length;
  }

  async load(): Promise<void> {
    if (!this.ctx.online() || !this.allowed()) return;
    this.loading.set(true);
    this.loadError.set(null);
    try {
      const list = (await this.api.terminals()).filter((t) => t.isActive);
      this.terminals.set(list);
      if (list.length === 1) this.chosen.set(list[0].id);
    } catch (error) {
      this.loadError.set(this.errors.describe(error));
    } finally {
      this.loading.set(false);
    }
  }

  protected async register(): Promise<void> {
    const terminal = this.chosen();
    if (!terminal || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.device.register(terminal, this.name().trim());
      this.registered.emit();
    } catch (error) {
      this.error.set(isTillError(error) ? this.i18n.t(`pos.till.register.errors.${error.code}`) : this.errors.describe(error));
    } finally {
      this.busy.set(false);
    }
  }

  private readonly i18n = inject(I18n);
}

/**
 * A blocked device (ADR 0015 §3): nothing new can be sold; what it made before the cut-off still posts, so its queue keeps draining.
 * Once nothing is left to send it can be forgotten and this browser registered again.
 */
@Component({
  selector: 'mk-till-revoked',
  imports: [MkButton, Icon, TranslatePipe, DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card mk-enter" role="alert">
      <span class="disc"><mk-icon name="ban" [size]="32" /></span>
      <h1>{{ 'pos.till.revoked.title' | t }}</h1>
      @if (device.record()?.revokedAt; as at) {
        <p class="hint"><bdi dir="ltr">{{ at | mkDate: 'datetime' }}</bdi></p>
      }
      <p class="hint">{{ 'pos.till.revoked.hint' | t }}</p>
      <p class="queue" data-testid="till-revoked-queue">{{ 'pos.till.revoked.queue' | t: { count: queue.pendingCount() } }}</p>
      <div class="acts">
        <button mkButton="tonal" type="button" (click)="ui.open('queue')"><mk-icon name="cloud-upload" [size]="18" />{{ 'pos.till.revoked.openQueue' | t }}</button>
        <button mkButton="text" type="button" (click)="ui.open('receipts')"><mk-icon name="receipt" [size]="18" />{{ 'pos.till.receipts.title' | t }}</button>
        <button mkButton="danger" type="button" [disabled]="queue.pendingCount() > 0" (click)="forget()">{{ 'pos.till.revoked.forget' | t }}</button>
      </div>
    </section>
  `,
  styles: `
    :host { display: grid; place-items: center; padding: 24px 16px; }
    .card { inline-size: min(100%, 32rem); display: grid; gap: 12px; justify-items: center; text-align: center; padding: 24px; border-radius: var(--mk-card-radius); background: var(--mk-surface-container-lowest); border: 1px solid var(--mk-outline-variant); }
    .disc { display: grid; place-items: center; inline-size: 64px; block-size: 64px; border-radius: 50%; background: var(--mk-danger); color: var(--mk-on-danger); }
    h1 { margin: 0; font: var(--mk-headline-s); }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-l); }
    .queue { margin: 0; font: var(--mk-title-m); }
    .acts { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; }
  `,
})
export class TillRevoked {
  protected readonly device = inject(TillDevice);
  protected readonly queue = inject(TillQueue);
  protected readonly ui = inject(TillUi);
  private readonly confirm = inject(ConfirmService);

  readonly forgotten = output<void>();

  protected async forget(): Promise<void> {
    if (!(await this.confirm.ask({ titleKey: 'pos.till.revoked.forgetTitle', messageKey: 'pos.till.revoked.forgetMessage', danger: true }))) return;
    await this.device.forget();
    this.forgotten.emit();
  }
}
