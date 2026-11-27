import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PosApi } from '../../core/api/api-pos';
import type { EReceiptDto, PosShiftStatus } from '../../core/api/api-pos.types';
import { ListsApi } from '../../core/api/api-workspace';
import { ErrorMessages } from '../../core/errors/error-messages';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, NumberPipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { SessionService } from '../../core/session/session.service';
import { MkButton } from '../../shared/ui/button';
import { Badge } from '../../shared/ui/chips';
import { EmptyState } from '../../shared/ui/empty-state';
import { Icon } from '../../shared/ui/icon/icon';
import type { IconName } from '../../shared/ui/icon/icons.generated';
import { Page } from '../../shared/ui/page';
import { Skeleton } from '../../shared/ui/skeleton';
import { POS_MODULE, POS_SENSITIVE, POS_TILL } from './pos.access';
import { eq } from './shared/pos-list';
import { PosNames } from './shared/pos-names';
import { PosDeadline, PosDeviceHealth, hoursLeftText } from './shared/pos-parts';
import {
  DEFAULT_SHIFT_ALERT_HOURS,
  type DeviceWatch,
  deadlineFromIssue,
  devicesToWatch,
  eReceiptsToWatch,
  hoursOpen,
  isOpenTooLong,
  levelTone,
} from './shared/pos-rules';
import { POS_STYLES } from './shared/pos-styles';

/** An open shift as the `pos.shifts` list answers it. */
interface OpenShiftRow {
  id: string;
  number: string;
  terminalId: string;
  deviceId: string;
  branchId: string;
  cashierId: string;
  status: PosShiftStatus;
  openedAt: string;
  openedOffline: boolean;
}

/** A panel's data: loading (undefined), failed (an error), or there. */
type Panel<T> = { state: 'loading' } | { state: 'error'; error: string } | { state: 'ready'; value: T };

interface QuickLink {
  key: string;
  icon: IconName;
  url: string;
  query?: Record<string, string>;
  /** Any of these opens it. */
  anyOf: readonly string[];
}

/** The module's screens, each as far as the user may open it. */
export const POS_HOME_LINKS: readonly QuickLink[] = [
  { key: 'till', icon: 'scan-barcode', url: '/pos/till', anyOf: [POS_TILL] },
  { key: 'terminals', icon: 'monitor-smartphone', url: '/pos/terminals', anyOf: ['pos.terminals.view'] },
  { key: 'shifts', icon: 'clock', url: '/pos/shifts', anyOf: ['pos.shifts.view'] },
  { key: 'receipts', icon: 'receipt', url: '/pos/receipts', anyOf: ['pos.sales.view'] },
  { key: 'cashMovements', icon: 'hand-coins', url: '/pos/cash-movements', anyOf: ['pos.cashMovements.view'] },
  { key: 'eReceipts', icon: 'qrcode', url: '/pos/e-receipts', anyOf: ['pos.sales.view'] },
  { key: 'negativeStock', icon: 'trending-down', url: '/pos/reports/negative-stock', anyOf: ['pos.reports.view'] },
  { key: 'settings', icon: 'sliders-h', url: '/pos/settings', anyOf: ['pos.setup.view'] },
  { key: 'pin', icon: 'key', url: '/pos/settings/pin', anyOf: [POS_SENSITIVE.override] },
];

const SHIFTS_SHOWN = 8;

/** A panel that could not load: the reason and Retry. */
@Component({
  selector: 'mk-pos-home-error',
  imports: [TranslatePipe, MkButton, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="error" role="alert">
      <mk-icon name="exclamation-circle" [size]="18" /><span>{{ message() }}</span>
      <button type="button" mkButton="text" size="sm" (click)="retry.emit()">{{ 'common.retry' | t }}</button>
    </div>
  `,
  styles: `
    .error { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-radius: var(--mk-field-radius); background: var(--mk-danger); color: var(--mk-on-danger); font: var(--mk-body-m); }
    .error span { flex: 1; min-inline-size: 0; }
  `,
})
export class PosHomeError {
  readonly message = input<string | null>(null);
  readonly retry = output<void>();
}
const DEVICES_SHOWN = 6;

/**
 * The point-of-sale home (/pos, P13): the till for whoever sells, then what needs a look now — shifts still open (marked once open longer
 * than the company's alert hours; a cashier sees their own), selling devices gone silent and tills holding receipts not synced yet (with the
 * oldest one's 24-hour e-receipt deadline), the Egyptian e-receipts near their deadline, late or to correct — and the module's screens. Each
 * panel shows only with its permission and loads on its own: a skeleton, an empty state, an error with Retry.
 */
@Component({
  selector: 'mk-pos-home-page',
  imports: [RouterLink, TranslatePipe, NumberPipe, DatePipe, Page, MkButton, Badge, EmptyState, Icon, Skeleton, PosDeadline, PosDeviceHealth, PosHomeError],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'pos.title' | t" [subtitle]="'pos.home.hint' | t" width="wide">
      @if (canTill) {
        <a mkActions mkButton="filled" routerLink="/pos/till"><mk-icon name="scan-barcode" />{{ 'pos.home.openTill' | t }}</a>
      }
      <div class="stack">
        @if (canTill && !canShifts) {
          <section class="card till mk-enter" aria-labelledby="ph-till">
            <h2 id="ph-till"><mk-icon name="scan-barcode" [size]="18" />{{ 'pos.home.tillTitle' | t }}</h2>
            <p class="hint">{{ 'pos.home.tillHint' | t }}</p>
            <div class="row"><a mkButton="filled" routerLink="/pos/till"><mk-icon name="scan-barcode" />{{ 'pos.home.openTill' | t }}</a></div>
          </section>
        }

        @if (canShifts || canDevices || canEReceipts()) {
          <div class="cards">
            @if (canShifts) {
              <section class="card mk-enter" aria-labelledby="ph-shifts" data-panel="shifts">
                <div class="card-head">
                  <h2 id="ph-shifts"><mk-icon name="clock" [size]="18" />{{ (allShifts ? 'pos.home.openShifts' : 'pos.home.myShifts') | t }}</h2>
                  @if (shifts(); as p) {
                    @if (p.state === 'ready' && p.value.total) {
                      <mk-badge tone="info"><bdi dir="ltr" class="mk-num">{{ p.value.total | mkNumber }}</bdi></mk-badge>
                    }
                  }
                </div>
                @switch (shifts().state) {
                  @case ('loading') {
                    <div class="skeletons" aria-hidden="true"><mk-skeleton height="44px" /><mk-skeleton height="44px" /><mk-skeleton height="44px" /></div>
                  }
                  @case ('error') {
                    <mk-pos-home-error [message]="shiftsError()" (retry)="loadShifts()" />
                  }
                  @default {
                    @if (!openShifts().length) {
                      <mk-empty-state [compact]="true" [title]="'pos.home.noOpenShifts' | t" [message]="(canTill ? 'pos.home.noOpenShiftsTill' : 'pos.home.noOpenShiftsHint') | t" />
                    } @else {
                      <ul class="rows">
                        @for (s of openShifts(); track s.id) {
                          <li class="item">
                            <a class="link strong" [routerLink]="['/pos/shifts', s.id]"><bdi dir="ltr">{{ s.number }}</bdi></a>
                            <span class="meta">{{ names.terminalName(s.terminalId) || '—' }} · {{ names.userName(s.cashierId) || '—' }}</span>
                            <span class="side">
                              <span class="muted">{{ 'pos.home.openFor' | t: { hours: s.hours } }}</span>
                              @if (s.tooLong) {
                                <mk-badge tone="danger"><mk-icon name="alarm-clock" [size]="13" />{{ 'pos.home.openTooLong' | t }}</mk-badge>
                              }
                              @if (s.openedOffline) {
                                <mk-badge tone="neutral"><mk-icon name="wifi-off" [size]="13" />{{ 'pos.flags.offline' | t }}</mk-badge>
                              }
                            </span>
                          </li>
                        }
                      </ul>
                      @if (tooLongCount()) {
                        <p class="hint warn"><mk-icon name="exclamation-triangle" [size]="14" />{{ 'pos.home.tooLongHint' | t: { count: tooLongCount(), hours: alertHours() } }}</p>
                      }
                    }
                    <div class="row end"><a mkButton="text" size="sm" routerLink="/pos/shifts" [queryParams]="{ open: 'true' }">{{ 'pos.home.allShifts' | t }}</a></div>
                  }
                }
              </section>
            }

            @if (canDevices) {
              <section class="card mk-enter" aria-labelledby="ph-devices" data-panel="devices">
                <div class="card-head">
                  <h2 id="ph-devices"><mk-icon name="tablet-smartphone" [size]="18" />{{ 'pos.home.devices' | t }}</h2>
                </div>
                @switch (devices().state) {
                  @case ('loading') {
                    <div class="skeletons" aria-hidden="true"><mk-skeleton height="44px" /><mk-skeleton height="44px" /></div>
                  }
                  @case ('error') {
                    <mk-pos-home-error [message]="devicesError()" (retry)="loadDevices()" />
                  }
                  @default {
                    @if (!watch().offline.length && !watch().unsynced.length) {
                      <mk-empty-state [compact]="true" [title]="'pos.home.devicesFine' | t" [message]="'pos.home.devicesFineHint' | t: { count: deviceCount() }" />
                    } @else {
                      @if (watch().offline.length) {
                        <h3>{{ 'pos.home.offline' | t: { count: watch().offline.length } }}</h3>
                        <ul class="rows">
                          @for (d of watch().offline.slice(0, devicesShown); track d.id) {
                            <li class="item">
                              <a class="link strong" [routerLink]="['/pos/devices', d.id]"><bdi dir="ltr">{{ d.code }}</bdi></a>
                              <span class="meta">{{ d.name }}</span>
                              <span class="side">
                                @if (d.lastContact) {
                                  <span class="muted">{{ 'pos.home.lastSeen' | t: { when: (d.lastContact | mkDate: 'relative') } }}</span>
                                } @else {
                                  <span class="muted">{{ 'pos.home.neverSeen' | t }}</span>
                                }
                                <mk-pos-device-health [device]="deviceOf(d)" />
                              </span>
                            </li>
                          }
                        </ul>
                      }
                      @if (watch().unsynced.length) {
                        <h3>{{ 'pos.home.unsynced' | t: { count: watch().unsynced.length } }}</h3>
                        <ul class="rows">
                          @for (d of watch().unsynced.slice(0, devicesShown); track d.id) {
                            <li class="item">
                              <a class="link strong" [routerLink]="['/pos/devices', d.id]"><bdi dir="ltr">{{ d.code }}</bdi></a>
                              <span class="meta">{{ 'pos.home.pendingReceipts' | t: { count: d.pending } }}</span>
                              <span class="side">
                                @if (d.oldestPendingIssuedAt) {
                                  <mk-badge [tone]="levelTone(d.level)"><mk-icon [name]="d.level >= 20 ? 'alarm-clock' : 'clock'" [size]="13" />{{ oldestText(d) }}</mk-badge>
                                }
                              </span>
                            </li>
                          }
                        </ul>
                      }
                    }
                    <div class="row end"><a mkButton="text" size="sm" routerLink="/pos/terminals">{{ 'pos.home.allTerminals' | t }}</a></div>
                  }
                }
              </section>
            }

            @if (canEReceipts()) {
              <section class="card mk-enter" aria-labelledby="ph-ereceipts" data-panel="eReceipts">
                <div class="card-head">
                  <h2 id="ph-ereceipts"><mk-icon name="qrcode" [size]="18" />{{ 'pos.home.eReceipts' | t }}</h2>
                </div>
                @switch (eReceipts().state) {
                  @case ('loading') {
                    <div class="counters" aria-hidden="true"><mk-skeleton height="64px" /><mk-skeleton height="64px" /><mk-skeleton height="64px" /></div>
                  }
                  @case ('error') {
                    <mk-pos-home-error [message]="eReceiptsError()" (retry)="loadEReceipts()" />
                  }
                  @default {
                    @if (!eWatch().near && !eWatch().late && !eWatch().correction) {
                      <mk-empty-state [compact]="true" [title]="'pos.home.eReceiptsFine' | t" [message]="'pos.home.eReceiptsFineHint' | t" />
                    } @else {
                      <div class="counters">
                        <a class="counter" routerLink="/pos/e-receipts" [queryParams]="{ state: 'Pending' }" [class.alarm]="eWatch().near > 0">
                          <bdi dir="ltr" class="mk-num count">{{ eWatch().near | mkNumber }}</bdi>
                          <span class="label">{{ 'pos.home.nearDeadline' | t }}</span>
                        </a>
                        <a class="counter" routerLink="/pos/e-receipts" [queryParams]="{ state: 'Late' }" [class.alarm]="eWatch().late > 0">
                          <bdi dir="ltr" class="mk-num count">{{ eWatch().late | mkNumber }}</bdi>
                          <span class="label">{{ 'pos.home.late' | t }}</span>
                        </a>
                        <a class="counter" routerLink="/pos/e-receipts/needs-correction" [class.alarm]="eWatch().correction > 0">
                          <bdi dir="ltr" class="mk-num count">{{ eWatch().correction | mkNumber }}</bdi>
                          <span class="label">{{ 'pos.home.toCorrect' | t }}</span>
                        </a>
                      </div>
                      @if (eWatch().nearest; as nearest) {
                        <p class="hint row">{{ 'pos.home.nearest' | t }} <mk-pos-deadline [submitBy]="nearest" /></p>
                      }
                    }
                  }
                }
              </section>
            }
          </div>
        }

        @if (links().length) {
          <section class="section" aria-labelledby="ph-links">
            <h2 id="ph-links" class="section-title">{{ 'pos.home.screens' | t }}</h2>
            <div class="links">
              @for (link of links(); track link.key) {
                <a class="tile" [routerLink]="link.url" [queryParams]="link.query ?? null">
                  <mk-icon [name]="link.icon" [size]="22" />
                  <span class="text"><span class="title">{{ 'pos.home.links.' + link.key | t }}</span><span class="tile-hint">{{ 'pos.home.linkHints.' + link.key | t }}</span></span>
                </a>
              }
            </div>
          </section>
        }
      </div>
    </mk-page>

  `,
  styles: [
    POS_STYLES,
    `
      .till { border-inline-start: 4px solid var(--mk-primary); }
      .cards > .card { container-type: inline-size; }
      .skeletons { display: grid; gap: 8px; }
      .rows { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; }
      /* The number above its details, the badges at the end (under them on a narrow card). */
      .item { display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: 'main side' 'meta side'; align-items: center; gap: 2px 12px; padding: 8px 0; border-block-end: 1px solid var(--mk-outline-variant); min-inline-size: 0; }
      .item:last-child { border-block-end: 0; }
      .item > a { grid-area: main; justify-self: start; }
      .strong { font: var(--mk-title-s); }
      .meta { grid-area: meta; min-inline-size: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .side { grid-area: side; display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px; max-inline-size: 260px; font: var(--mk-body-s); }
      @container (max-width: 420px) {
        .item { grid-template-columns: minmax(0, 1fr); grid-template-areas: 'main' 'meta' 'side'; }
        .side { justify-content: flex-start; max-inline-size: none; }
      }
      .end { justify-content: flex-end; }
      .warn { display: flex; align-items: center; gap: 6px; color: var(--mk-error); }
      .counters { display: grid; gap: 10px; grid-template-columns: repeat(3, minmax(0, 1fr)); }
      .counter { display: grid; gap: 2px; padding: 10px 12px; border-radius: var(--mk-field-radius); background: var(--mk-surface-container-high); color: var(--mk-on-surface); text-decoration: none; }
      .counter:hover { background: var(--mk-state-hover); }
      .counter:focus-visible, .tile:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
      .counter .count { font: var(--mk-headline-s); font-weight: 600; }
      .counter .label { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
      .counter.alarm .count { color: var(--mk-error); }
      .section { display: grid; gap: 10px; }
      .section-title { margin: 0; font: var(--mk-title-m); font-weight: 600; }
      .links { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(min(250px, 100%), 1fr)); }
      .tile { display: flex; align-items: start; gap: 14px; padding: 14px 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); color: var(--mk-on-surface); text-decoration: none; }
      :host-context([data-density='desktop']) .tile { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
      .tile:hover { background: var(--mk-state-hover); }
      .tile mk-icon { color: var(--mk-primary); }
      .text { display: grid; gap: 2px; min-inline-size: 0; }
      .title { font: var(--mk-title-s); }
      .tile-hint { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    `,
  ],
})
export class PosHomePage {
  private readonly api = inject(PosApi);
  private readonly lists = inject(ListsApi);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);
  protected readonly names = inject(PosNames);

  protected readonly canTill = this.session.can(POS_TILL, POS_MODULE);
  protected readonly canShifts = this.session.can('pos.shifts.view', POS_MODULE);
  protected readonly canDevices = this.session.can('pos.terminals.view', POS_MODULE);
  private readonly canSales = this.session.can('pos.sales.view', POS_MODULE);
  private readonly canSettings = this.session.can('pos.setup.view', POS_MODULE);
  /** Without it the API answers one's own shifts only. */
  protected readonly allShifts = this.session.can(POS_SENSITIVE.allShifts);
  protected readonly devicesShown = DEVICES_SHOWN;
  protected readonly levelTone = levelTone;

  private readonly company = computed(() => this.branches.company());
  /** The e-receipts are Egypt's (D11). */
  protected readonly canEReceipts = computed(() => this.canSales && (this.company()?.country ?? 'EG') === 'EG');
  protected readonly links = computed(() => POS_HOME_LINKS.filter((l) => this.session.canAny(l.anyOf, POS_MODULE)));

  protected readonly shifts = signal<Panel<{ rows: OpenShiftRow[]; total: number }>>({ state: 'loading' });
  protected readonly devices = signal<Panel<number>>({ state: 'loading' });
  protected readonly eReceipts = signal<Panel<{ pending: EReceiptDto[]; late: EReceiptDto[]; correction: EReceiptDto[] }>>({ state: 'loading' });
  protected readonly alertHours = signal(DEFAULT_SHIFT_ALERT_HOURS);
  private readonly now = signal(Date.now());

  protected readonly shiftsError = computed(() => errorOf(this.shifts()));
  protected readonly devicesError = computed(() => errorOf(this.devices()));
  protected readonly eReceiptsError = computed(() => errorOf(this.eReceipts()));

  protected readonly openShifts = computed(() => {
    const p = this.shifts();
    if (p.state !== 'ready') return [];
    return p.value.rows.slice(0, SHIFTS_SHOWN).map((s) => ({ ...s, hours: hoursOpen(s.openedAt, this.now()), tooLong: isOpenTooLong(s.openedAt, this.alertHours(), this.now()) }));
  });
  protected readonly tooLongCount = computed(() => {
    const p = this.shifts();
    return p.state === 'ready' ? p.value.rows.filter((s) => isOpenTooLong(s.openedAt, this.alertHours(), this.now())).length : 0;
  });
  protected readonly watch = computed(() => devicesToWatch(this.names.terminals(), this.now()));
  protected readonly deviceCount = computed(() => this.names.terminals().reduce((n, t) => n + t.devices.filter((d) => !d.revokedAt).length, 0));
  protected readonly eWatch = computed(() => {
    const p = this.eReceipts();
    return p.state === 'ready' ? eReceiptsToWatch(p.value.pending, p.value.late, p.value.correction, this.now()) : eReceiptsToWatch([], [], [], this.now());
  });

  private sequence = 0;

  constructor() {
    // The branch (and its company) picks the data: read everything again when it changes.
    effect(() => {
      this.company();
      untracked(() => void this.loadAll());
    });
  }

  private async loadAll(): Promise<void> {
    this.now.set(Date.now());
    const run = ++this.sequence;
    await Promise.all([this.loadAlertHours(run), this.loadShifts(), this.loadDevices(), this.loadEReceipts()]);
  }

  /** The company's alert hours (the settings need `pos.setup` View; the default otherwise). */
  private async loadAlertHours(run: number): Promise<void> {
    const company = this.company()?.id;
    if (!this.canSettings || !company) return;
    try {
      const settings = await this.api.settings(company);
      if (run === this.sequence) this.alertHours.set(settings.shiftAlertHours);
    } catch {
      // The default stands.
    }
  }

  protected readonly loadShifts = async (): Promise<void> => {
    if (!this.canShifts) return;
    this.shifts.set({ state: 'loading' });
    try {
      const result = await this.lists.query('pos.shifts', {
        page: 1,
        pageSize: 50,
        filters: [eq('status', 'Open')],
        sort: [{ field: 'openedAt', desc: false }],
        includeCustomFields: false,
      });
      const rows = result.items as unknown as OpenShiftRow[];
      this.shifts.set({ state: 'ready', value: { rows, total: result.total } });
      // The terminals' names come with the devices panel (`pos.terminals` View).
      void this.names.loadUsers(rows.map((r) => r.cashierId));
    } catch (failure) {
      this.shifts.set({ state: 'error', error: this.errors.describe(failure) });
    }
  };

  protected readonly loadDevices = async (): Promise<void> => {
    if (!this.canDevices) return;
    this.devices.set({ state: 'loading' });
    try {
      const terminals = await this.names.refreshTerminals();
      this.devices.set({ state: 'ready', value: terminals.length });
    } catch (failure) {
      this.devices.set({ state: 'error', error: this.errors.describe(failure) });
    }
  };

  protected readonly loadEReceipts = async (): Promise<void> => {
    const company = this.company()?.id;
    if (!this.canEReceipts() || !company) return;
    this.eReceipts.set({ state: 'loading' });
    try {
      const [pending, late, correction] = await Promise.all([
        this.api.eReceipts({ companyId: company, state: 'Pending', take: 500 }),
        this.api.eReceipts({ companyId: company, state: 'Late', take: 500 }),
        this.api.eReceiptsNeedingCorrection(company),
      ]);
      this.eReceipts.set({ state: 'ready', value: { pending, late, correction } });
    } catch (failure) {
      this.eReceipts.set({ state: 'error', error: this.errors.describe(failure) });
    }
  };

  /** The shape the health badge reads, from a watched device. */
  protected deviceOf(d: DeviceWatch) {
    return this.names.device(d.id) ?? { revokedAt: null, lastSeenAt: d.lastContact, lastSyncAt: null, heartbeatAt: null, hasOpenShift: d.health === 'silent' };
  }

  /** "Oldest unsynced: 5 h left" / "… 3 h late" for a device's queue. */
  protected oldestText(d: DeviceWatch): string {
    const deadline = deadlineFromIssue(d.oldestPendingIssuedAt ?? new Date(this.now()).toISOString(), this.now());
    return this.i18n.t('pos.home.oldestPending', { when: hoursLeftText(deadline.hoursLeft, this.i18n) });
  }
}

function errorOf<T>(panel: Panel<T>): string | null {
  return panel.state === 'error' ? panel.error : null;
}
