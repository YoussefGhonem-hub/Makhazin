import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { PosApi } from '../../../../core/api/api-pos';
import type { ShiftTotals } from '../../../../core/api/api-pos.types';
import { ErrorMessages } from '../../../../core/errors/error-messages';
import { TranslatePipe } from '../../../../core/i18n/pipes';
import { MkButton } from '../../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../../shared/ui/dialog';
import { Icon } from '../../../../shared/ui/icon/icon';
import { MkInput } from '../../../../shared/ui/input';
import { MkNumberInput } from '../../../../shared/ui/number-input';
import { Skeleton } from '../../../../shared/ui/skeleton';
import { TillSession } from '../data/till-session';
import { TillPrinter } from '../receipt/till-printer';
import { resultReason } from '../status/queue-panel';
import { TillContext } from '../state/till-context';
import { TillReceipts } from '../state/till-receipts';
import { TillShift } from '../state/till-shift';
import { TillUi } from '../state/till-ui';
import { localTotals } from './shift-record';
import { TillShiftReportView } from './shift-report';

/**
 * No open shift: open one with the float counted into the drawer (`ShiftOpen`, online or offline). After a close it shows the shift's
 * Z figures (the server's once it answered, else the till's own) with Print, then lets the next shift open.
 */
@Component({
  selector: 'mk-till-open-shift',
  imports: [MkButton, MkInput, MkNumberInput, Icon, TranslatePipe, TillShiftReportView],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let s = shift.current();
    <section class="card mk-enter">
      @if (s && s.status !== 'open') {
        <span class="disc is-done"><mk-icon name="check-circle" [size]="32" /></span>
        <h1>{{ (s.status === 'closed' ? 'pos.till.shift.closedTitle' : 'pos.till.shift.closingTitle') | t: { number: s.number } }}</h1>
        @if (s.status === 'closing') {
          <p class="hint">
            {{ (shift.waitingFor() !== null ? 'pos.till.shift.closingWaiting' : 'pos.till.shift.closingQueued') | t: { count: shift.waitingFor() ?? 0 } }}
          </p>
        }
        @if (s.close; as c) {
          <mk-till-shift-report class="report" [shift]="s" [totals]="serverZ() ?? c.totals" [final]="true" [local]="!serverZ()" />
        }
        <div class="acts">
          @if (s.close; as c) {
            <button mkButton="tonal" type="button" (click)="printer.print({ kind: 'report', shift: s, totals: serverZ() ?? c.totals, final: true })">
              <mk-icon name="print" [size]="18" />{{ 'pos.till.shift.printZ' | t }}
            </button>
          }
          <button mkButton="filled" type="button" (click)="shift.dismiss()">{{ 'pos.till.shift.next' | t }}</button>
        </div>
      } @else {
        <span class="disc"><mk-icon name="door-open" [size]="32" /></span>
        <h1>{{ 'pos.till.shift.openTitle' | t }}</h1>
        @if (!allowed()) {
          <p class="hint">{{ 'pos.till.shift.noPermission' | t }}</p>
        } @else {
          <p class="hint">{{ 'pos.till.shift.openHint' | t }}</p>
          <label class="mk-field" for="till-float">
            <span class="mk-field__label">{{ 'pos.till.shift.float' | t }}</span>
            <mk-number-input inputId="till-float" [(value)]="float" [min]="0" [fractionDigits]="ctx.decimals()" [suffix]="ctx.currency()" (keydown.enter)="open()" />
          </label>
          <label class="mk-field">
            <span class="mk-field__label">{{ 'pos.till.shift.notes' | t }}</span>
            <input mkInput id="till-shift-notes" dir="auto" maxlength="500" [value]="notes()" (input)="notes.set($any($event.target).value)" />
          </label>
          @if (!ctx.online()) {
            <p class="note"><mk-icon name="wifi-off" [size]="16" />{{ 'pos.till.shift.offline' | t }}</p>
          }
          @if (error()) {
            <p class="error" role="alert">{{ error() }}</p>
          }
          <button mkButton="filled" type="button" data-testid="till-open-shift" [loading]="busy()" [disabled]="(float() ?? -1) < 0" (click)="open()">
            <mk-icon name="door-open" [size]="18" />{{ 'pos.till.shift.open' | t }}
          </button>
        }
      }
    </section>
  `,
  styles: `
    :host { display: grid; place-items: center; padding: 24px 16px; }
    .card { inline-size: min(100%, 30rem); display: grid; gap: 14px; padding: 24px; border-radius: var(--mk-card-radius); background: var(--mk-surface-container-lowest); border: 1px solid var(--mk-outline-variant); }
    .disc { justify-self: center; display: grid; place-items: center; inline-size: 64px; block-size: 64px; border-radius: 50%; background: var(--mk-primary-container); color: var(--mk-on-primary-container); }
    .disc.is-done { background: var(--mk-success); color: var(--mk-on-success); }
    h1 { margin: 0; text-align: center; font: var(--mk-headline-s); }
    .hint { margin: 0; text-align: center; color: var(--mk-on-surface-variant); font: var(--mk-body-l); }
    .note { margin: 0; display: flex; gap: 6px; align-items: center; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .error { margin: 0; color: var(--mk-error); font: var(--mk-body-m); }
    .report { border: 1px solid var(--mk-outline-variant); border-radius: 12px; }
    .acts { display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; }
    button[data-testid] { justify-self: center; min-inline-size: 12rem; }
  `,
})
export class TillOpenShift {
  protected readonly ctx = inject(TillContext);
  protected readonly shift = inject(TillShift);
  protected readonly printer = inject(TillPrinter);
  private readonly errors = inject(ErrorMessages);
  private readonly ui = inject(TillUi);
  private readonly api = inject(PosApi);
  private readonly session = inject(TillSession);

  protected readonly float = signal<number | null>(0);
  protected readonly notes = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly allowed = computed(() => this.ctx.can('pos.shifts.create'));
  /** The server's Z report of the closed shift (online, with `pos.shifts.view`). */
  protected readonly serverZ = signal<ShiftTotals | null>(null);

  constructor() {
    effect(() => {
      const s = this.shift.current();
      const closed = s?.status === 'closed' ? s.id : null;
      untracked(() => void this.fetchZ(closed));
    });
  }

  private async fetchZ(shiftId: string | null): Promise<void> {
    this.serverZ.set(null);
    if (!shiftId || !this.ctx.online() || !this.ctx.can('pos.shifts.view')) return;
    try {
      if (await this.session.ensureOnline()) this.serverZ.set((await this.api.shiftReport(shiftId)).totals);
    } catch {
      // The till's own figures stay.
    }
  }

  protected async open(): Promise<void> {
    const float = this.float() ?? 0;
    if (this.busy() || float < 0 || !this.allowed()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const outcome = await this.shift.open(float, this.notes().trim() || null);
      if (!outcome.ok) this.error.set(resultReason(this.errors, outcome.result));
      else this.ui.refocus();
    } catch (error) {
      this.error.set(this.errors.describe(error));
    } finally {
      this.busy.set(false);
    }
  }
}

/**
 * The shift's X report while it is open: the server's live figures online (`GET /api/pos/shifts/{id}/report`, with `pos.shifts.view`),
 * else the till's own (its receipts and cash movements); printed on the roll.
 */
@Component({
  selector: 'mk-till-report-dialog',
  imports: [MkDialog, MkDialogFooter, MkButton, Icon, Skeleton, TranslatePipe, TillShiftReportView],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [visible]="ui.dialog() === 'report'" [header]="'pos.till.report.x' | t" width="26rem" (closed)="ui.close('report')">
      @if (shift.current(); as s) {
        @if (loading()) {
          <mk-skeleton height="320px" radius="12px" />
        } @else {
          <mk-till-shift-report [shift]="s" [totals]="totals()!" [local]="!server()" />
        }
      }
      <ng-container mkDialogFooter>
        <button mkButton="text" type="button" (click)="ui.close('report')">{{ 'common.close' | t }}</button>
        <button mkButton="filled" type="button" [disabled]="!totals()" (click)="print()"><mk-icon name="print" [size]="18" />{{ 'pos.till.report.print' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
})
export class TillReportDialog {
  protected readonly ui = inject(TillUi);
  protected readonly shift = inject(TillShift);
  private readonly ctx = inject(TillContext);
  private readonly receipts = inject(TillReceipts);
  private readonly api = inject(PosApi);
  private readonly session = inject(TillSession);
  private readonly printer = inject(TillPrinter);

  protected readonly loading = signal(false);
  protected readonly server = signal<ShiftTotals | null>(null);
  private readonly local = computed(() => {
    const s = this.shift.current();
    return s ? localTotals(s, this.receipts.forShift(s.id), this.ctx.methods()) : null;
  });
  protected readonly totals = computed(() => this.server() ?? this.local());

  constructor() {
    effect(() => {
      if (this.ui.dialog() === 'report') untracked(() => void this.fetch());
    });
  }

  private async fetch(): Promise<void> {
    this.server.set(null);
    const s = this.shift.current();
    if (!s || !this.ctx.online() || !this.ctx.can('pos.shifts.view')) return;
    this.loading.set(true);
    try {
      if (await this.session.ensureOnline()) this.server.set((await this.api.shiftReport(s.id)).totals);
    } catch {
      // Not on the server yet (opened offline), or no access: the till's own figures.
    } finally {
      this.loading.set(false);
    }
  }

  protected print(): void {
    const s = this.shift.current();
    const totals = this.totals();
    if (s && totals) this.printer.print({ kind: 'report', shift: s, totals, final: false });
  }
}
