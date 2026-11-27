import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PosApi } from '../../../core/api/api-pos';
import type { DeviceStatusDto, PosDeviceDto, SyncRecordDto } from '../../../core/api/api-pos.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { PageService } from '../../../core/layout/page.service';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import { POS_MODULE } from '../pos.access';
import { PosNames } from '../shared/pos-names';
import { PosDeviceHealth, PosEtaState, hoursLeftText } from '../shared/pos-parts';
import { deadlineFromIssue, formatSeries, lastContact, levelTone } from '../shared/pos-rules';
import { POS_STYLES } from '../shared/pos-styles';
import { RegisterNote, ReplaceNote } from './device-notes';
import { RevokeDialog } from './revoke-dialog';

type SyncRow = SyncRecordDto & { id: string };

/**
 * A registered device (P13, ADR 0015 §3, §14.8): how it is doing (its last call, sync and heartbeat; the receipts it still holds and the
 * oldest one's 24-hour deadline), its ETA POS (serial, model, OS, state — activated here while P44 is not there), its next numbers and the
 * receipt numbers missing below its highest one, and its last 50 sync outcomes. A supervisor activates it at the ETA or blocks it; there is
 * no reset: a replacement is a new device.
 */
@Component({
  selector: 'mk-pos-device-page',
  imports: [RouterLink, TranslatePipe, DatePipe, Page, MkButton, Badge, Icon, Skeleton, StateSwitcher, StateTemplate, DataGrid, GridCell, PosDeviceHealth, PosEtaState, RevokeDialog, ReplaceNote, RegisterNote],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()">
      @if (status(); as s) {
        @if (canEdit() && !s.device.revokedAt) {
          @if (s.device.etaState === 'Pending') {
            <button mkActions type="button" mkButton="tonal" [loading]="activating()" (click)="activate(s.device)"><mk-icon name="verified" />{{ 'pos.devices.activateEta' | t }}</button>
          }
          <button mkActions type="button" mkButton="danger-text" (click)="revoking.set(true)"><mk-icon name="ban" />{{ 'pos.devices.revoke' | t }}</button>
        }
      }
      <mk-state-switcher [state]="state()" [errorMessage]="error()" (retry)="load()">
        <ng-template mkState="loading"><mk-skeleton height="360px" radius="18px" /></ng-template>
        <ng-template mkState="content">
          @if (status(); as s) {
            <div class="stack">
              @if (s.device.revokedAt) {
                <div class="banner danger" role="status">
                  <mk-icon name="ban" [size]="18" />
                  <span>
                    {{ 'pos.devices.revokedOn' | t: { at: (s.device.revokedAt | mkDate: 'datetime'), until: (s.device.acceptUntil ?? s.device.revokedAt | mkDate: 'datetime') } }}
                    @if (s.device.revokeReason) {
                      <br /><strong>{{ 'pos.devices.reason' | t }}:</strong> {{ s.device.revokeReason }}
                    }
                  </span>
                </div>
              }
              <div class="chips">
                <mk-pos-device-health [device]="s.device" />
                <mk-pos-eta-state [state]="s.device.etaState" />
                @if (s.device.hasOpenShift) {
                  <mk-badge tone="info"><mk-icon name="clock" [size]="13" />{{ 'pos.devices.shiftOpen' | t }}</mk-badge>
                }
                @if (terminalName()) {
                  <a class="link" [routerLink]="['/pos/terminals', s.device.terminalId]">{{ terminalName() }}</a>
                }
              </div>

              <div class="cards">
                <section class="card" aria-labelledby="d-contact">
                  <h2 id="d-contact"><mk-icon name="activity" [size]="18" />{{ 'pos.devices.contact' | t }}</h2>
                  <dl class="facts">
                    <div><dt>{{ 'pos.devices.lastContact' | t }}</dt><dd>{{ (contact() | mkDate: 'relative') || ('pos.devices.neverSeen' | t) }}</dd></div>
                    <div><dt>{{ 'pos.devices.lastSeen' | t }}</dt><dd>{{ (s.device.lastSeenAt | mkDate: 'datetime') || '—' }}</dd></div>
                    <div><dt>{{ 'pos.devices.lastSync' | t }}</dt><dd>{{ (s.device.lastSyncAt | mkDate: 'datetime') || '—' }}</dd></div>
                    <div><dt>{{ 'pos.devices.heartbeat' | t }}</dt><dd>{{ (s.device.heartbeatAt | mkDate: 'datetime') || '—' }}</dd></div>
                    <div><dt>{{ 'pos.devices.registeredAt' | t }}</dt><dd>{{ s.device.registeredAt | mkDate: 'datetime' }}</dd></div>
                    <div><dt>{{ 'pos.devices.registeredBy' | t }}</dt><dd>{{ names.userName(s.device.registeredBy) || '—' }}</dd></div>
                  </dl>
                </section>

                <section class="card" aria-labelledby="d-queue">
                  <h2 id="d-queue"><mk-icon name="cloud-upload" [size]="18" />{{ 'pos.devices.queue' | t }}</h2>
                  @if (s.device.pendingReceipts > 0) {
                    <p class="queue" [attr.data-tone]="queueTone()">
                      <bdi dir="ltr" class="mk-num big">{{ s.device.pendingReceipts }}</bdi>
                      <span>{{ 'pos.devices.pendingReceipts' | t: { count: s.device.pendingReceipts } }}</span>
                    </p>
                    @if (s.device.oldestPendingIssuedAt) {
                      <dl class="facts">
                        <div><dt>{{ 'pos.devices.oldestPending' | t }}</dt><dd>{{ s.device.oldestPendingIssuedAt | mkDate: 'datetime' }}</dd></div>
                        <div>
                          <dt>{{ 'pos.devices.deadline' | t }}</dt>
                          <dd><mk-badge [tone]="queueTone()"><mk-icon name="alarm-clock" [size]="13" />{{ queueLeft() }}</mk-badge></dd>
                        </div>
                      </dl>
                    }
                    <p class="hint">{{ 'pos.devices.queueHint' | t }}</p>
                  } @else {
                    <p class="hint"><mk-icon name="check-circle" [size]="16" /> {{ 'pos.devices.queueEmpty' | t }}</p>
                  }
                </section>

                <section class="card" aria-labelledby="d-eta">
                  <h2 id="d-eta"><mk-icon name="qrcode" [size]="18" />{{ 'pos.devices.eta' | t }}</h2>
                  <dl class="facts">
                    <div><dt>{{ 'pos.devices.etaSerial' | t }}</dt><dd><bdi dir="ltr" class="mono">{{ s.device.etaSerial }}</bdi></dd></div>
                    <div><dt>{{ 'pos.devices.etaState' | t }}</dt><dd><mk-pos-eta-state [state]="s.device.etaState" /></dd></div>
                    <div><dt>{{ 'pos.devices.etaModel' | t }}</dt><dd>{{ s.device.etaModel || '—' }}</dd></div>
                    <div><dt>{{ 'pos.devices.etaOs' | t }}</dt><dd>{{ s.device.etaOsVersion || '—' }}</dd></div>
                    <div><dt>{{ 'pos.devices.etaActivatedAt' | t }}</dt><dd>{{ (s.device.etaActivatedAt | mkDate: 'datetime') || '—' }}</dd></div>
                    @if (s.device.authoritySerial) {
                      <div><dt>{{ 'pos.devices.authoritySerial' | t }}</dt><dd><bdi dir="ltr" class="mono">{{ s.device.authoritySerial }}</bdi></dd></div>
                    }
                  </dl>
                  @if (s.device.etaState === 'Pending' && !s.device.revokedAt) {
                    <p class="hint">{{ 'pos.devices.etaPendingHint' | t }}</p>
                  }
                </section>

                <section class="card" aria-labelledby="d-numbers">
                  <h2 id="d-numbers"><mk-icon name="hash" [size]="18" />{{ 'pos.devices.numbers' | t }}</h2>
                  <dl class="facts">
                    <div><dt>{{ 'pos.devices.nextReceipt' | t }}</dt><dd><bdi dir="ltr" class="mono">{{ series(s.numbers.receiptFormat, s.numbers.nextReceipt) }}</bdi></dd></div>
                    <div><dt>{{ 'pos.devices.nextShift' | t }}</dt><dd><bdi dir="ltr" class="mono">{{ series(s.numbers.shiftFormat, s.numbers.nextShift) }}</bdi></dd></div>
                    <div><dt>{{ 'pos.devices.nextCash' | t }}</dt><dd><bdi dir="ltr" class="mono">{{ series(s.numbers.cashMovementFormat, s.numbers.nextCashMovement) }}</bdi></dd></div>
                  </dl>
                  <h3>{{ 'pos.devices.gaps' | t }}</h3>
                  @if (s.receiptGaps.length) {
                    <p class="hint">{{ 'pos.devices.gapsHint' | t: { count: s.receiptGaps.length } }}</p>
                    <ul class="gaps">
                      @for (g of s.receiptGaps.slice(0, 60); track g) {
                        <li><bdi dir="ltr" class="mono">{{ series(s.numbers.receiptFormat, g) }}</bdi></li>
                      }
                    </ul>
                  } @else {
                    <p class="hint">{{ 'pos.devices.noGaps' | t }}</p>
                  }
                </section>
              </div>

              <section class="card wide" aria-labelledby="d-sync">
                <h2 id="d-sync"><mk-icon name="refresh" [size]="18" />{{ 'pos.devices.syncLog' | t }}</h2>
                <mk-data-grid gridId="pos.device.sync" [rows]="syncRows()" [columns]="syncColumns()" [savedFilters]="null" [clickable]="false" [pageSize]="10" [emptyTitle]="'pos.devices.noSync' | t" [emptyMessage]="'pos.devices.noSyncHint' | t">
                  <ng-template mkCell="status" let-row>
                    <mk-badge [tone]="statusTone($any(row).status)">{{ 'pos.syncStatus.' + $any(row).status | t }}</mk-badge>
                  </ng-template>
                  <ng-template mkCell="code" let-row>
                    @if ($any(row).code) {
                      <span [title]="$any(row).code">{{ codeText($any(row).code) }}</span>
                    } @else {
                      <span class="muted">—</span>
                    }
                  </ng-template>
                </mk-data-grid>
              </section>

              <div class="cards">
                <section class="card"><mk-pos-replace-note [canRevoke]="canEdit() && !s.device.revokedAt" (revoke)="revoking.set(true)" /></section>
                <section class="card"><mk-pos-register-note [terminalCode]="terminalCode()" /></section>
              </div>
            </div>
          }
        </ng-template>
      </mk-state-switcher>
    </mk-page>

    <mk-pos-revoke-dialog [(visible)]="revoking" [device]="status()?.device ?? null" (revoked)="load()" />
  `,
  styles: [
    POS_STYLES,
    `
      .queue { display: flex; align-items: baseline; gap: 10px; margin: 0; }
      .queue .big { font: var(--mk-headline-m); font-weight: 600; }
      .queue[data-tone='attention'] .big { color: var(--mk-tertiary); }
      .queue[data-tone='warning'] .big, .queue[data-tone='danger'] .big { color: var(--mk-error); }
      .gaps { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; }
      .gaps li { padding: 2px 8px; border-radius: 999px; background: var(--mk-surface-container-high); font: var(--mk-label-m); }
      .hint mk-icon { color: var(--mk-success); vertical-align: middle; }
    `,
  ],
})
export class DevicePage implements OnInit {
  private readonly api = inject(PosApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  private readonly page = inject(PageService);
  protected readonly names = inject(PosNames);

  readonly id = input.required<string>();
  protected readonly status = signal<DeviceStatusDto | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly activating = signal(false);
  protected readonly revoking = signal(false);
  private readonly now = signal(Date.now());

  protected readonly canEdit = computed(() => this.session.can('pos.terminals.edit', POS_MODULE));
  protected readonly state = computed<ViewState>(() => (this.error() && !this.status() ? 'error' : this.status() ? 'content' : 'loading'));
  protected readonly title = computed(() => {
    const d = this.status()?.device;
    return d ? `${d.code} · ${d.name}` : this.i18n.t('pos.devices.device');
  });
  protected readonly terminalName = computed(() => this.names.terminalName(this.status()?.device.terminalId));
  protected readonly terminalCode = computed(() => this.names.terminal(this.status()?.device.terminalId)?.code ?? this.status()?.device.code.split('-')[0] ?? '');
  protected readonly contact = computed(() => (this.status() ? lastContact(this.status()!.device) : null));
  private readonly queueDeadline = computed(() => {
    const at = this.status()?.device.oldestPendingIssuedAt;
    return at ? deadlineFromIssue(at, this.now()) : null;
  });
  protected readonly queueTone = computed(() => levelTone(this.queueDeadline()?.level ?? 0));
  protected readonly queueLeft = computed(() => hoursLeftText(this.queueDeadline()?.hoursLeft ?? 0, this.i18n));

  protected readonly syncRows = computed<SyncRow[]>(() => (this.status()?.recent ?? []).map((r) => ({ ...r, id: r.clientId })));
  protected readonly syncColumns = computed<GridColumn<SyncRow>[]>(() => [
    { field: 'lastReceivedAt', headerKey: 'pos.devices.receivedAt', type: 'datetime', sortable: true, mobile: 'meta', width: '170px' },
    { field: 'kind', headerKey: 'pos.devices.kind', value: (r) => this.i18n.t(`pos.syncKind.${r.kind}`), sortable: true, groupable: true, filter: 'text', mobile: 'title', width: '150px' },
    { field: 'status', headerKey: 'common.status', type: 'custom', value: (r) => r.status, sortable: true, groupable: true, mobile: 'status', width: '130px' },
    { field: 'code', headerKey: 'pos.devices.code', type: 'custom', value: (r) => r.code ?? '', sortable: true, mobile: 'subtitle' },
    { field: 'attempts', headerKey: 'pos.devices.attempts', type: 'number', sortable: true, width: '100px' },
    { field: 'offline', headerKey: 'pos.devices.offline', type: 'boolean', sortable: true, width: '100px' },
    { field: 'firstReceivedAt', headerKey: 'pos.devices.firstReceivedAt', type: 'datetime', hidden: true, width: '170px' },
    { field: 'clientId', headerKey: 'pos.devices.clientId', ltr: true, hidden: true, width: '300px' },
  ]);

  ngOnInit(): void {
    void this.load();
    void this.names.loadTerminals();
  }

  protected async load(): Promise<void> {
    this.error.set(null);
    try {
      const s = await this.api.device(this.id());
      this.now.set(Date.now());
      this.status.set(s);
      this.page.setTitle(`${s.device.code} · ${s.device.name}`);
      void this.names.loadUsers([s.device.registeredBy]);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    }
  }

  protected series(format: string, sequence: number): string {
    return formatSeries(format, sequence);
  }

  protected statusTone(status: SyncRecordDto['status']): 'success' | 'neutral' | 'info' | 'warning' | 'danger' {
    switch (status) {
      case 'Accepted':
        return 'success';
      case 'Duplicate':
        return 'neutral';
      case 'Pending':
        return 'info';
      case 'Refused':
      case 'Failed':
        return 'warning';
      default:
        return 'danger';
    }
  }

  protected codeText(code: string): string {
    const key = this.i18n.find(`errors.${code}`);
    return key ? this.i18n.t(key) : code;
  }

  protected async activate(device: PosDeviceDto): Promise<void> {
    if (!(await this.confirm.ask({ titleKey: 'pos.devices.activateTitle', messageKey: 'pos.devices.activateMessage', params: { code: device.code, serial: device.etaSerial }, acceptKey: 'pos.devices.activateEta' }))) return;
    this.activating.set(true);
    try {
      await this.api.activateDeviceEta(device.id);
      this.notify.success('pos.devices.activated', { code: device.code });
      await this.load();
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.activating.set(false);
    }
  }
}
