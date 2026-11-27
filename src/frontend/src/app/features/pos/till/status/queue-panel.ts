import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ApiError } from '../../../../core/api/api-error';
import type { SaleResultData, SyncItemResult } from '../../../../core/api/api-pos.types';
import { ErrorMessages } from '../../../../core/errors/error-messages';
import { Notify } from '../../../../core/errors/notify.service';
import { DatePipe, TranslatePipe } from '../../../../core/i18n/pipes';
import { MkButton } from '../../../../shared/ui/button';
import { Badge, type BadgeTone } from '../../../../shared/ui/chips';
import { ConfirmService } from '../../../../shared/ui/confirm';
import { MkDialog } from '../../../../shared/ui/dialog';
import { EmptyState } from '../../../../shared/ui/empty-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { TillQueue, type QueuedItem, type QueueState } from '../data/till-queue';
import { TillContext } from '../state/till-context';
import { TillUi } from '../state/till-ui';

const TONES: Record<QueueState, BadgeTone> = {
  pending: 'neutral',
  sending: 'info',
  sent: 'success',
  waiting: 'warning',
  failed: 'warning',
  rejected: 'danger',
  discarded: 'neutral',
};

/** A queued item as the panel shows it. */
interface QueueRow {
  item: QueuedItem;
  tone: BadgeTone;
  reason: string | null;
  flags: string[];
  eReceiptState: string | null;
  missing: number | null;
  canRetry: boolean;
  canDiscard: boolean;
  canRemove: boolean;
}

/**
 * The sync queue (ADR 0015 §5.3): what waits to be sent, what the server refused or rejected (the reason translated, the flags) with a
 * way to resolve each — retry after a fix, discard (confirmed), remove a refused online item that never reached the books, or ask a
 * supervisor (the back office's shifts and the device page) — and what was sent lately, with the e-receipts the server says need a
 * correction.
 */
@Component({
  selector: 'mk-till-queue-panel',
  imports: [MkDialog, MkButton, Badge, Icon, EmptyState, TranslatePipe, DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [visible]="ui.dialog() === 'queue'" kind="drawer" width="34rem" [header]="'pos.till.queue.title' | t" (closed)="ui.close('queue')">
      <div class="head">
        <p class="status">
          <span class="dot" [class.is-off]="!ctx.online()"></span>
          {{ (ctx.online() ? 'pos.till.top.online' : 'pos.till.top.offline') | t }}
          @if (queue.lastSyncAt(); as last) {
            · {{ 'pos.till.queue.lastSync' | t }} <bdi dir="ltr">{{ last | mkDate: 'datetime' }}</bdi>
          }
        </p>
        @if (queue.lastError(); as failure) {
          <p class="failure" role="status"><mk-icon name="wifi-off" [size]="16" />{{ 'pos.till.queue.failure' | t: { code: failure.code } }}</p>
        }
        <button mkButton="tonal" type="button" [loading]="queue.syncing()" [disabled]="!ctx.online()" (click)="syncNow()">
          <mk-icon name="refresh" [size]="18" />{{ 'pos.till.queue.syncNow' | t }}
        </button>
      </div>

      @if (rows().length === 0) {
        <mk-empty-state [compact]="true" [title]="'pos.till.queue.empty' | t" [message]="'pos.till.queue.emptyHint' | t" />
      }
      @for (group of groups(); track group.key) {
        @if (group.rows.length) {
          <h3 class="group">{{ group.title | t: { count: group.rows.length } }}</h3>
          <ul class="rows">
            @for (row of group.rows; track row.item.clientId) {
              <li class="row" [attr.data-state]="row.item.state" data-testid="till-queue-row">
                <div class="line1">
                  <span class="kind">{{ 'pos.syncKind.' + row.item.kind | t }}</span>
                  <bdi dir="ltr" class="label">{{ row.item.label }}</bdi>
                  <mk-badge [tone]="row.tone">{{ 'pos.till.queue.state.' + row.item.state | t }}</mk-badge>
                </div>
                <p class="meta">
                  <bdi dir="ltr">{{ row.item.enqueuedAt | mkDate: 'datetime' }}</bdi>
                  @if (row.item.attempts > 0) {
                    · {{ 'pos.till.queue.attempts' | t: { count: row.item.attempts } }}
                  }
                  @if (row.item.item.offline) {
                    · {{ 'pos.flags.offline' | t }}
                  }
                </p>
                @if (row.reason) {
                  <p class="reason" role="note"><mk-icon name="exclamation-circle" [size]="16" />{{ row.reason }}</p>
                }
                @if (row.missing !== null) {
                  <p class="meta">{{ 'pos.till.queue.missing' | t: { count: row.missing } }}</p>
                }
                @if (row.flags.length) {
                  <p class="flags">
                    @for (f of row.flags; track f) {
                      <mk-badge tone="warning">{{ 'pos.flags.' + f | t }}</mk-badge>
                    }
                  </p>
                }
                @if (row.eReceiptState) {
                  <p class="flags"><mk-badge tone="danger">{{ 'pos.eReceiptState.' + row.eReceiptState | t }}</mk-badge></p>
                }
                @if (row.canRetry || row.canDiscard || row.canRemove) {
                  <div class="acts">
                    @if (row.canRetry) {
                      <button mkButton="tonal" size="sm" type="button" (click)="retry(row)"><mk-icon name="refresh" [size]="16" />{{ 'pos.till.queue.retry' | t }}</button>
                    }
                    @if (row.canRemove) {
                      <button mkButton="outlined" size="sm" type="button" (click)="remove(row)">{{ 'pos.till.queue.remove' | t }}</button>
                    }
                    @if (row.canDiscard) {
                      <button mkButton="danger-text" size="sm" type="button" (click)="discard(row)">{{ 'pos.till.queue.discard' | t }}</button>
                    }
                  </div>
                }
              </li>
            }
          </ul>
        }
      }
      @if (attention()) {
        <section class="resolve">
          <h3 class="group">{{ 'pos.till.queue.resolveTitle' | t }}</h3>
          <p>{{ 'pos.till.queue.resolveHint' | t }}</p>
          <div class="acts">
            @if (ctx.can('pos.shifts.view')) {
              <a mkButton="text" size="sm" href="/pos/shifts" target="_blank" rel="noopener"><mk-icon name="external-link" [size]="16" />{{ 'pos.till.queue.openShifts' | t }}</a>
            }
            @if (ctx.can('pos.terminals.view') && ctx.deviceRecord(); as d) {
              <a mkButton="text" size="sm" [href]="'/pos/devices/' + d.deviceId" target="_blank" rel="noopener"><mk-icon name="external-link" [size]="16" />{{ 'pos.till.queue.openDevice' | t }}</a>
            }
          </div>
        </section>
      }
    </mk-dialog>
  `,
  styles: `
    .head { display: grid; gap: 8px; padding-block-end: 12px; border-block-end: 1px solid var(--mk-outline-variant); justify-items: start; }
    .status { margin: 0; display: flex; align-items: center; gap: 6px; font: var(--mk-label-l); flex-wrap: wrap; }
    .dot { inline-size: 10px; block-size: 10px; border-radius: 50%; background: var(--mk-success); }
    .dot.is-off { background: var(--mk-attention); }
    .failure { margin: 0; display: flex; align-items: center; gap: 6px; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .group { margin: 16px 0 8px; font: var(--mk-title-s); color: var(--mk-on-surface-variant); }
    .rows { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
    .row { padding: 10px 12px; border-radius: var(--mk-card-radius); background: var(--mk-surface-container-low); border: 1px solid var(--mk-outline-variant); display: grid; gap: 4px; }
    .row[data-state='rejected'] { border-color: var(--mk-error); }
    .line1 { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .kind { font: var(--mk-title-s); }
    .label { font: var(--mk-body-m); color: var(--mk-on-surface-variant); flex: 1; }
    .meta { margin: 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .reason { margin: 0; display: flex; gap: 6px; align-items: flex-start; color: var(--mk-error); font: var(--mk-body-m); }
    .flags { margin: 0; display: flex; gap: 4px; flex-wrap: wrap; }
    .acts { display: flex; gap: 8px; flex-wrap: wrap; margin-block-start: 4px; }
    .resolve p { margin: 0 0 8px; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
  `,
})
export class TillQueuePanel {
  protected readonly ui = inject(TillUi);
  protected readonly queue = inject(TillQueue);
  protected readonly ctx = inject(TillContext);
  private readonly errors = inject(ErrorMessages);
  private readonly confirm = inject(ConfirmService);
  private readonly notify = inject(Notify);
  private readonly busy = signal(false);

  protected readonly rows = computed<QueueRow[]>(() => [...this.queue.items()].reverse().filter((q) => q.state !== 'discarded').map((q) => this.row(q)));
  protected readonly groups = computed(() => {
    const rows = this.rows();
    return [
      { key: 'attention', title: 'pos.till.queue.attention', rows: rows.filter((r) => r.item.state === 'rejected' || !!r.eReceiptState) },
      { key: 'waiting', title: 'pos.till.queue.waitingGroup', rows: rows.filter((r) => r.item.state !== 'rejected' && r.item.state !== 'sent') },
      { key: 'sent', title: 'pos.till.queue.sentGroup', rows: rows.filter((r) => r.item.state === 'sent' && !r.eReceiptState).slice(0, 30) },
    ];
  });
  protected readonly attention = computed(() => this.groups()[0].rows.length > 0);

  private row(q: QueuedItem): QueueRow {
    const result = q.result ?? null;
    const error = q.lastError;
    const code = error && error.status !== 'network' ? error.code : null;
    const data = (result?.data ?? null) as Partial<SaleResultData> & { missing?: string[] | null } | null;
    const state = data?.eReceipt?.state;
    return {
      item: q,
      tone: TONES[q.state],
      reason: code ? this.errors.describe(new ApiError(0, code, {}, detailsOf(error?.details))) : null,
      flags: (result?.flags ?? []).filter((f) => f !== 'offline'),
      eReceiptState: state === 'NeedsCorrection' || state === 'Late' ? state : null,
      missing: q.kind === 'ShiftClose' && q.state === 'waiting' ? (data?.missing?.length ?? null) : null,
      canRetry: q.state === 'rejected' || q.state === 'failed',
      canDiscard: q.state === 'rejected' || q.state === 'failed',
      canRemove: q.state === 'rejected' && error?.status === 'Refused',
    };
  }

  protected async syncNow(): Promise<void> {
    await this.queue.flush();
  }

  protected async retry(row: QueueRow): Promise<void> {
    await this.act(() => this.queue.retry(row.item.clientId));
    void this.queue.flush();
  }

  protected async remove(row: QueueRow): Promise<void> {
    if (!(await this.confirm.ask({ titleKey: 'pos.till.queue.removeTitle', messageKey: 'pos.till.queue.removeMessage', acceptKey: 'pos.till.queue.remove', danger: true }))) return;
    await this.act(() => this.queue.remove(row.item.clientId));
  }

  protected async discard(row: QueueRow): Promise<void> {
    if (!(await this.confirm.ask({ titleKey: 'pos.till.queue.discardTitle', messageKey: 'pos.till.queue.discardMessage', acceptKey: 'pos.till.queue.discard', danger: true }))) return;
    await this.act(() => this.queue.discard(row.item.clientId));
  }

  private async act(work: () => Promise<unknown>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await work();
    } catch (error) {
      this.notify.error(error);
    } finally {
      this.busy.set(false);
    }
  }
}

function detailsOf(details: unknown): Record<string, unknown> {
  return details && typeof details === 'object' && !Array.isArray(details) ? (details as Record<string, unknown>) : {};
}

/** The translated reason of a sync result (`pos.errors.<CODE>`, or another module's code). */
export function resultReason(errors: ErrorMessages, result: SyncItemResult): string {
  return errors.describe(new ApiError(0, result.code ?? 'UNKNOWN', {}, detailsOf(result.details)));
}
