import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { formatRelative } from '../../../../core/i18n/format';
import { I18n } from '../../../../core/i18n/i18n.service';
import { DatePipe, TranslatePipe } from '../../../../core/i18n/pipes';
import { PreferencesService } from '../../../../core/theme/preferences.service';
import { Wordmark } from '../../../../shared/ui/brand';
import { MkIconButton } from '../../../../shared/ui/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import { MkTooltip } from '../../../../shared/ui/tooltip';
import { TillQueue } from '../data/till-queue';
import { TillContext } from '../state/till-context';
import { TillShift } from '../state/till-shift';
import { TillUi } from '../state/till-ui';

/**
 * The till's top bar (DESIGN §10.3), always on screen: the wordmark, the terminal and device, the cashier, the shift (number and since
 * when, or closing and what it waits for), the connection (an `attention` dot and a label when offline, the last sync and how many items
 * wait) with the queue button, help (F1) and back to the app.
 */
@Component({
  selector: 'mk-till-top-bar',
  imports: [RouterLink, Wordmark, Icon, MkIconButton, MkTooltip, TranslatePipe, DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="brand">
      <mk-wordmark />
      @if (device(); as d) {
        <span class="device" [mkTooltip]="ctx.name(ctx.terminal())">
          <mk-icon name="point-of-sale" [size]="18" /><bdi dir="ltr">{{ d.code }}</bdi>
        </span>
      }
    </div>
    <div class="facts">
      @if (ctx.user(); as u) {
        <span class="fact who"><mk-icon name="user" [size]="16" /><span dir="auto">{{ u.displayName }}</span></span>
      }
      @if (shift(); as s) {
        <span class="fact shift" [class.is-closing]="s.status !== 'open'" data-testid="till-shift-status">
          <mk-icon name="clock" [size]="16" />
          @if (s.status === 'open') {
            <span>{{ 'pos.till.top.shift' | t }} <bdi dir="ltr">{{ s.number }}</bdi></span>
            <span class="since">{{ 'pos.till.top.since' | t }} <bdi dir="ltr">{{ s.openedAt | mkDate: 'time' }}</bdi></span>
          } @else if (s.status === 'closing') {
            <span>{{ (waitingFor() !== null ? 'pos.till.top.closingWaiting' : 'pos.till.top.closing') | t: { count: waitingFor() ?? 0 } }}</span>
          } @else {
            <span>{{ 'pos.till.top.closed' | t }}</span>
          }
        </span>
      } @else if (device()) {
        <span class="fact shift is-closing"><mk-icon name="clock" [size]="16" />{{ 'pos.till.top.noShift' | t }}</span>
      }
    </div>
    <div class="actions">
      <button
        type="button"
        class="sync"
        [class.is-offline]="!ctx.online()"
        data-testid="till-connection"
        [attr.aria-label]="connectionLabel()"
        [mkTooltip]="syncTooltip()"
        (click)="ui.open('queue')"
      >
        <span class="dot" [class.is-off]="!ctx.online()" aria-hidden="true"></span>
        <span class="label">{{ (ctx.online() ? 'pos.till.top.online' : 'pos.till.top.offline') | t }}</span>
        @if (pending() > 0) {
          <span class="count" data-testid="till-queue-count">{{ 'pos.till.top.waiting' | t: { count: pending() } }}</span>
        }
        <mk-icon [name]="queue.syncing() ? 'refresh' : 'cloud-upload'" [size]="18" [class.spin]="queue.syncing()" />
      </button>
      <button mkIconButton type="button" [label]="'pos.till.top.help' | t" (click)="ui.open('help')"><mk-icon name="keyboard" /></button>
      <a mkIconButton routerLink="/pos" [label]="'pos.till.backToApp' | t"><mk-icon name="arrow-left" /></a>
    </div>
  `,
  styles: `
    :host {
      display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 8px 16px; min-block-size: 56px;
      background: var(--mk-surface-container-lowest); border-block-end: 1px solid var(--mk-outline-variant);
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .device, .fact { display: inline-flex; align-items: center; gap: 6px; font: var(--mk-label-l); color: var(--mk-on-surface-variant); white-space: nowrap; }
    .device { padding: 4px 10px; border-radius: 999px; background: var(--mk-surface-container); color: var(--mk-on-surface); }
    .facts { display: flex; align-items: center; gap: 16px; flex: 1; min-inline-size: 0; flex-wrap: wrap; }
    .shift { color: var(--mk-on-surface); }
    .shift.is-closing { color: var(--mk-tertiary); }
    .since { color: var(--mk-on-surface-variant); }
    .actions { display: flex; align-items: center; gap: 4px; margin-inline-start: auto; }
    .sync {
      display: inline-flex; align-items: center; gap: 8px; min-block-size: 44px; padding: 0 14px; border-radius: 999px; cursor: pointer;
      border: 1px solid var(--mk-outline-variant); background: var(--mk-surface-container-low); color: var(--mk-on-surface); font: var(--mk-label-l);
      transition: background var(--mk-fast) var(--mk-ease-standard);
    }
    .sync:hover { background: var(--mk-surface-container-high); }
    .sync:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .sync.is-offline { border-color: var(--mk-attention); }
    .dot { inline-size: 10px; block-size: 10px; border-radius: 50%; background: var(--mk-success); box-shadow: 0 0 0 2px var(--mk-surface-container-lowest); }
    .dot.is-off { background: var(--mk-attention); }
    .count { color: var(--mk-on-surface-variant); }
    .spin { animation: mk-spin 1s linear infinite; }
    @keyframes mk-spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .spin { animation: none; } }
    @media (max-width: 599px) { .since, .who { display: none; } }
  `,
})
export class TillTopBar {
  protected readonly ctx = inject(TillContext);
  protected readonly queue = inject(TillQueue);
  protected readonly ui = inject(TillUi);
  private readonly shifts = inject(TillShift);
  private readonly i18n = inject(I18n);
  private readonly prefs = inject(PreferencesService);

  protected readonly device = this.ctx.deviceRecord;
  protected readonly shift = this.shifts.current;
  protected readonly waitingFor = this.shifts.waitingFor;
  protected readonly pending = this.queue.pendingCount;
  /** Online or offline, the items waiting and the last sync ("3 minutes ago"). */
  protected readonly syncTooltip = computed(() => {
    const now = this.ctx.tick();
    const last = this.queue.lastSyncAt();
    const state = this.i18n.t(this.ctx.online() ? 'pos.till.top.online' : 'pos.till.top.offline');
    const when = last ? this.i18n.t('pos.till.top.lastSync', { time: formatRelative(last, this.prefs.locale(), this.prefs.digitStyle(), Math.max(now, Date.parse(last))) }) : this.i18n.t('pos.till.top.neverSynced');
    return [state, this.i18n.t('pos.till.top.waiting', { count: this.pending() }), when].join(' · ');
  });
  protected readonly connectionLabel = this.syncTooltip;
}
