import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import type { EInvoiceStatus, EReceiptState, EtaPosState, PosDeviceDto, PosShiftStatus } from '../../../core/api/api-pos.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { Badge, BadgeTone, StatusChip, StatusTone } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { deviceHealth, eReceiptDeadline, healthTone, levelTone } from './pos-rules';

const SHIFT_TONES: Record<PosShiftStatus, StatusTone> = { Open: 'primary', Closing: 'tertiary', Closed: 'outline' };

/** A shift's status as an outlined chip: open, closing (waiting for items), closed. */
@Component({
  selector: 'mk-pos-shift-status',
  imports: [StatusChip, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<mk-status-chip [tone]="tone()">{{ 'pos.shiftStatus.' + status() | t }}</mk-status-chip>`,
})
export class PosShiftStatusChip {
  readonly status = input.required<PosShiftStatus>();
  protected readonly tone = computed(() => SHIFT_TONES[this.status()] ?? 'outline');
}

export const E_RECEIPT_TONES: Record<EReceiptState, BadgeTone> = {
  Pending: 'info',
  NeedsCorrection: 'danger',
  Late: 'warning',
  Submitted: 'info',
  Valid: 'success',
  Invalid: 'danger',
  Rejected: 'danger',
  Corrected: 'neutral',
};

/** An e-receipt's ETA state as a badge. */
@Component({
  selector: 'mk-pos-ereceipt-state',
  imports: [Badge, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<mk-badge [tone]="tone()">{{ 'pos.eReceiptState.' + state() | t }}</mk-badge>`,
})
export class PosEReceiptState {
  readonly state = input.required<EReceiptState>();
  protected readonly tone = computed(() => E_RECEIPT_TONES[this.state()] ?? 'neutral');
}

const ETA_TONES: Record<EtaPosState, BadgeTone> = { Pending: 'attention', Active: 'success', Deactivated: 'neutral' };

/** A device's ETA POS registration (D11): waiting for activation, active, deactivated with its revocation. */
@Component({
  selector: 'mk-pos-eta-state',
  imports: [Badge, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<mk-badge [tone]="tone()">{{ 'pos.etaState.' + state() | t }}</mk-badge>`,
})
export class PosEtaState {
  readonly state = input.required<EtaPosState>();
  protected readonly tone = computed(() => ETA_TONES[this.state()] ?? 'neutral');
}

const E_INVOICE_TONES: Record<EInvoiceStatus, BadgeTone> = { NotRequired: 'neutral', Pending: 'info', Submitted: 'info', Accepted: 'success', Rejected: 'danger', Cancelled: 'neutral' };

/** A receipt's e-invoice status (the P12 document's). */
@Component({
  selector: 'mk-pos-einvoice',
  imports: [Badge, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<mk-badge [tone]="tone()">{{ 'pos.eInvoiceStatus.' + status() | t }}</mk-badge>`,
})
export class PosEInvoiceStatus {
  readonly status = input.required<EInvoiceStatus>();
  protected readonly tone = computed(() => E_INVOICE_TONES[this.status()] ?? 'neutral');
}

/** Flags that need someone to look (the others are information). */
const WARNING_FLAGS = new Set([
  'negativeStock',
  'discountAboveLimit',
  'returnWithoutPermission',
  'cashPayoutAboveLimit',
  'overrideUnverified',
  'deviceRevoked',
  'cashierInactive',
  'concurrentShift',
  'eReceiptMissing',
  'eReceiptInvalid',
  'eReceiptUuidMismatch',
  'eReceiptChainBroken',
  'eReceiptTotalsMismatch',
  'eReceiptLate',
]);

/**
 * The sync flags of a receipt, a shift or a cash movement, as badges (what drifted offline, what a supervisor approved). A map gives a count
 * per flag (the X/Z report). Unknown flags show as they came.
 */
@Component({
  selector: 'mk-pos-flags',
  imports: [Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (items().length) {
      <ul class="flags" [attr.aria-label]="label()">
        @for (f of items(); track f.flag) {
          <li>
            <mk-badge [tone]="f.warn ? 'warning' : 'neutral'">
              @if (f.warn) {
                <mk-icon name="exclamation-triangle" [size]="13" />
              }
              {{ f.text }}
              @if (f.count !== null) {
                <bdi dir="ltr" class="mk-num">× {{ f.count }}</bdi>
              }
            </mk-badge>
          </li>
        }
      </ul>
    } @else if (empty()) {
      <span class="none">{{ empty() }}</span>
    }
  `,
  styles: `
    .flags { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; }
    .none { color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
  `,
})
export class PosFlags {
  private readonly i18n = inject(I18n);
  readonly flags = input<readonly string[] | Readonly<Record<string, number>> | null | undefined>([]);
  readonly empty = input<string | null>(null);
  readonly label = input<string | null>(null);

  protected readonly items = computed(() => {
    const value = this.flags() ?? [];
    const entries: [string, number | null][] = Array.isArray(value) ? value.map((f) => [f, null]) : Object.entries(value).filter(([, n]) => n > 0);
    return entries.map(([flag, count]) => ({
      flag,
      count,
      warn: WARNING_FLAGS.has(flag),
      text: this.i18n.has(`pos.flags.${flag}`) ? this.i18n.t(`pos.flags.${flag}`) : flag,
    }));
  });
}

/**
 * The hours left before an e-receipt's 24-hour deadline, coloured at 12 h, 20 h and past 24 h of age (the alert levels). Nothing for one the
 * ETA no longer waits for.
 */
@Component({
  selector: 'mk-pos-deadline',
  imports: [Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (deadline(); as d) {
      <mk-badge [tone]="tone()"><mk-icon [name]="d.level >= 20 ? 'alarm-clock' : 'clock'" [size]="13" />{{ text() }}</mk-badge>
    }
  `,
})
export class PosDeadline {
  private readonly i18n = inject(I18n);
  readonly submitBy = input.required<string>();
  readonly state = input<EReceiptState>('Pending');
  /** The moment to count from (tests and screenshots pin it); now by default. */
  readonly now = input<number | null>(null);

  protected readonly deadline = computed(() => eReceiptDeadline({ state: this.state(), submitBy: this.submitBy() }, this.now() ?? Date.now()));
  protected readonly tone = computed(() => levelTone(this.deadline()?.level ?? 0));
  protected readonly text = computed(() => hoursLeftText(this.deadline()?.hoursLeft ?? 0, this.i18n));
}

/** "5 h left", "40 min left", "3 h late". */
export function hoursLeftText(hoursLeft: number, i18n: Pick<I18n, 't'>): string {
  if (hoursLeft <= 0) return i18n.t('pos.deadline.late', { hours: Math.max(1, Math.floor(-hoursLeft)) });
  if (hoursLeft < 1) return i18n.t('pos.deadline.minutesLeft', { minutes: Math.max(1, Math.floor(hoursLeft * 60)) });
  return i18n.t('pos.deadline.hoursLeft', { hours: Math.floor(hoursLeft) });
}

/** How a device is doing (online, silent with a shift open, idle, never called, revoked). */
@Component({
  selector: 'mk-pos-device-health',
  imports: [Badge, Icon, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-badge [tone]="tone()"><mk-icon [name]="icon()" [size]="13" />{{ 'pos.health.' + health() | t }}</mk-badge>
  `,
})
export class PosDeviceHealth {
  readonly device = input.required<Pick<PosDeviceDto, 'revokedAt' | 'lastSeenAt' | 'lastSyncAt' | 'heartbeatAt' | 'hasOpenShift'>>();
  readonly now = input<number | null>(null);
  protected readonly health = computed(() => deviceHealth(this.device(), this.now() ?? Date.now()));
  protected readonly tone = computed(() => healthTone(this.health()));
  protected readonly icon = computed(() => {
    switch (this.health()) {
      case 'online':
        return 'wifi' as const;
      case 'silent':
        return 'wifi-off' as const;
      case 'revoked':
        return 'ban' as const;
      default:
        return 'clock' as const;
    }
  });
}
