import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DatePipe, TranslatePipe } from '../../../../core/i18n/pipes';
import { MkButton } from '../../../../shared/ui/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import { TillClock } from '../data/till-clock';
import { TillDevice } from '../data/till-device';
import { TillHeartbeat } from '../data/till-heartbeat';
import { TillQueue } from '../data/till-queue';
import { TillSession } from '../data/till-session';
import { TillContext } from '../state/till-context';
import { TillReceipts } from '../state/till-receipts';
import { TillUi } from '../state/till-ui';
import { tillWarnings } from './warnings';

/** The banners above the counter (status/warnings.ts): each says what happened and what to do, with its action. */
@Component({
  selector: 'mk-till-banners',
  imports: [RouterLink, MkButton, Icon, TranslatePipe, DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (w of warnings(); track w.kind) {
      <div class="banner mk-enter" [attr.data-kind]="w.kind" [attr.role]="w.kind === 'deadline' || w.kind === 'revoked' ? 'alert' : 'status'">
        <mk-icon [name]="icon(w.kind)" [size]="20" />
        <div class="text">
          @switch (w.kind) {
            @case ('revoked') {
              <strong>{{ 'pos.till.banner.revoked' | t }}</strong><span>{{ 'pos.till.banner.revokedHint' | t }}</span>
            }
            @case ('sessionEnded') {
              <strong>{{ 'pos.till.banner.sessionEnded' | t }}</strong><span>{{ 'pos.till.banner.sessionEndedHint' | t }}</span>
            }
            @case ('deadline') {
              <strong>{{ 'pos.till.banner.deadline' + $any(w).level | t }}</strong>
              <span>
                {{ 'pos.till.banner.deadlineHint' | t: { count: queue.pendingCount() } }}
                @if ($any(w).oldest) {
                  <bdi dir="ltr">{{ $any(w).oldest | mkDate: 'datetime' }}</bdi>
                }
              </span>
            }
            @case ('rejected') {
              <strong>{{ 'pos.till.banner.rejected' | t: { count: $any(w).count } }}</strong><span>{{ 'pos.till.banner.rejectedHint' | t }}</span>
            }
            @case ('corrections') {
              <strong>{{ 'pos.till.banner.corrections' | t: { count: $any(w).count } }}</strong><span>{{ 'pos.till.banner.correctionsHint' | t }}</span>
            }
            @case ('etaPending') {
              <strong>{{ 'pos.till.banner.etaPending' | t }}</strong><span>{{ 'pos.till.banner.etaPendingHint' | t }}</span>
            }
          }
        </div>
        @switch (w.kind) {
          @case ('sessionEnded') {
            <a mkButton="tonal" size="sm" routerLink="/login" [queryParams]="{ returnUrl: '/pos/till' }">{{ 'pos.till.banner.signIn' | t }}</a>
          }
          @case ('etaPending') {}
          @default {
            <button mkButton="tonal" size="sm" type="button" (click)="ui.open('queue')">{{ 'pos.till.banner.openQueue' | t }}</button>
          }
        }
      </div>
    }
  `,
  styles: `
    :host { display: grid; gap: 8px; }
    :host:empty { display: none; }
    .banner {
      display: flex; align-items: center; gap: 12px; padding: 10px 14px; border-radius: var(--mk-card-radius);
      background: var(--mk-tertiary-container); color: var(--mk-on-tertiary-container);
    }
    .banner[data-kind='revoked'], .banner[data-kind='rejected'], .banner[data-kind='deadline'] { background: var(--mk-danger); color: var(--mk-on-danger); }
    .banner[data-kind='etaPending'] { background: var(--mk-info); color: var(--mk-on-info); }
    .text { flex: 1; display: grid; gap: 2px; font: var(--mk-body-m); }
    strong { font: var(--mk-title-s); }
  `,
})
export class TillBanners {
  protected readonly ui = inject(TillUi);
  protected readonly queue = inject(TillQueue);
  private readonly ctx = inject(TillContext);
  private readonly clock = inject(TillClock);
  private readonly device = inject(TillDevice);
  private readonly heartbeat = inject(TillHeartbeat);
  private readonly session = inject(TillSession);
  private readonly receipts = inject(TillReceipts);

  protected readonly warnings = computed(() => {
    this.ctx.tick();
    return tillWarnings({
      eReceipts: !!this.ctx.config()?.eReceipt,
      oldestUnsent: this.queue.oldestUnsentReceiptAt(),
      now: this.clock.nowMs(),
      heartbeatLevel: this.heartbeat.last()?.alertLevel ?? null,
      rejected: this.queue.rejected().length,
      corrections: this.receipts.needingCorrection().length,
      revoked: this.device.revoked(),
      sessionEnded: this.session.sessionEnded(),
      etaPending: (this.heartbeat.last()?.etaState ?? this.ctx.config()?.eReceipt?.posState) === 'Pending',
    });
  });

  protected icon(kind: string) {
    switch (kind) {
      case 'revoked':
        return 'ban' as const;
      case 'sessionEnded':
        return 'lock' as const;
      case 'deadline':
        return 'alarm-clock' as const;
      case 'etaPending':
        return 'info-circle' as const;
      default:
        return 'exclamation-triangle' as const;
    }
  }
}
