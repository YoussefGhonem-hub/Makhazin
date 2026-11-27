import { ChangeDetectionStrategy, Component, Injector, OnInit, computed, effect, inject, input, runInInjectionContext, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { TreasuryApi } from '../../core/api/api-treasury';
import type { IncomingChequeRow, OutgoingChequeRow } from '../../core/api/api-treasury.types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, MoneyPipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { SessionService } from '../../core/session/session.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { ListSource } from '../../shared/data-grid/list-source';
import { Lookups } from '../../shared/lookups/lookups';
import { TreasuryAccountPicker } from '../../shared/pickers';
import { MkButton } from '../../shared/ui/button';
import { todayIso } from '../../shared/ui/calendar';
import { Badge, StatusChip } from '../../shared/ui/chips';
import { MkDatePicker } from '../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../shared/ui/dialog';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { Page } from '../../shared/ui/page';
import { MkRadioGroup } from '../../shared/ui/radio';
import { scopedListSource } from '../partners/scoped-list';
import { CHEQUE_TONES, daysToDue, depositable } from './cheque-model';
import { TREASURY_MODULE } from './treasury.access';

export type ChequeDirection = 'incoming' | 'outgoing';
type Row = IncomingChequeRow | OutgoingChequeRow;
type Show = 'open' | 'due' | 'all';

/**
 * Cheques received (in the safe, deposited, collected, bounced) or issued (issued, cleared, cancelled), by due date:
 * those still open, those due by a date (the address of the due-cheques alert), or all. Received cheques in the safe
 * are chosen and deposited at a bank together.
 */
@Component({
  selector: 'mk-cheques-page',
  imports: [ReactiveFormsModule, TranslatePipe, DatePipe, DigitsPipe, MoneyPipe, Page, DataGrid, GridCell, MkButton, MkRadioGroup, MkDatePicker, MkDialog, MkDialogFooter, Field, StatusChip, Badge, Icon, TreasuryAccountPicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'treasury.cheques.' + direction() + '.title' | t" [subtitle]="'treasury.cheques.' + direction() + '.hint' | t" width="wide">
      @if (canDeposit()) {
        <button mkActions type="button" mkButton="filled" [disabled]="!selection().length" (click)="openDeposit()">
          <mk-icon name="landmark" />{{ selection().length ? ('treasury.cheques.depositChosen' | t: { count: selection().length }) : ('treasury.cheques.depositNone' | t) }}
        </button>
      }
      <mk-data-grid
        [gridId]="'tr.' + direction() + 'Cheques'"
        [source]="list"
        [selectable]="canDeposit()"
        [(selection)]="selection"
        [emptyTitle]="'treasury.cheques.empty' | t"
        [emptyMessage]="'treasury.cheques.emptyHint' | t"
        (rowClick)="open($event)"
      >
        <ng-container mkGridActions>
          <mk-radio-group appearance="segmented" [options]="shows()" [value]="showValue()" (valueChange)="setShow($any($event))" [ariaLabel]="'treasury.cheques.show' | t" />
          @if (showValue() === 'due') {
            <mk-date-picker class="due" inputId="cheques-due" [value]="dueDate()" (valueChange)="setDue($event)" [clearable]="false" [ariaLabel]="'treasury.cheques.dueBy' | t" />
          }
        </ng-container>
        <ng-template mkCell="status" let-row>
          <mk-status-chip [tone]="tones[$any(row).status] ?? 'outline'">{{ 'treasury.cheques.status.' + $any(row).status | t }}</mk-status-chip>
        </ng-template>
        <ng-template mkCell="dueDate" let-row>
          <span class="due-cell">
            {{ $any(row).dueDate | mkDate }}
            @if (isOpen($any(row).status)) {
              @if (days($any(row).dueDate); as d) {
                <mk-badge [tone]="d < 0 ? 'danger' : d <= 7 ? 'warning' : 'neutral'">{{ (d < 0 ? 'treasury.cheques.overdueBy' : 'treasury.cheques.dueIn') | t: { count: abs(d) } }}</mk-badge>
              } @else {
                <mk-badge tone="warning">{{ 'treasury.cheques.dueToday' | t }}</mk-badge>
              }
            }
          </span>
        </ng-template>
      </mk-data-grid>
    </mk-page>

    <mk-dialog [(visible)]="depositing" [header]="'treasury.cheques.deposit' | t" width="32rem">
      <form id="deposit-form" class="dialog-form" [formGroup]="depositForm" (ngSubmit)="deposit()" novalidate>
        <p class="muted">{{ 'treasury.cheques.depositHelp' | t: { count: selection().length, amount: (chosenTotal() | mkMoney: chosenCurrency() ?? '') } }}</p>
        <ul class="chosen">
          @for (c of selection(); track c.id) {
            <li><bdi dir="ltr">{{ c.number | mkDigits }}</bdi><span class="muted">{{ c.dueDate | mkDate }}</span><bdi dir="ltr" class="mk-num">{{ c.amount | mkMoney: c.currencyCode }}</bdi></li>
          }
        </ul>
        <mk-field for="d-bank" [label]="'treasury.cheques.bankAccount' | t" [control]="depositForm.controls.bankAccountId" required>
          <mk-treasury-account-picker inputId="d-bank" formControlName="bankAccountId" kind="BankAccount" purpose="receive" [currency]="chosenCurrency()" />
        </mk-field>
        <mk-field for="d-date" [label]="'treasury.cheques.depositDate' | t" [control]="depositForm.controls.date" required>
          <mk-date-picker inputId="d-date" formControlName="date" [clearable]="false" />
        </mk-field>
        @if (depositError(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="depositing.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="deposit-form" mkButton="filled" [loading]="busy()">{{ 'treasury.cheques.deposit' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .due { min-inline-size: 170px; }
    .due-cell { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .dialog-form { display: grid; gap: 14px; }
    .chosen { display: grid; gap: 6px; max-block-size: 220px; overflow: auto; margin: 0; padding: 0; list-style: none; }
    .chosen li { display: flex; align-items: center; gap: 10px; font: var(--mk-body-m); }
    .chosen li .mk-num { margin-inline-start: auto; }
    .muted { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .error { margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class ChequesPage implements OnInit {
  private readonly api = inject(TreasuryApi);
  private readonly lookups = inject(Lookups);
  private readonly router = inject(Router);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly injector = inject(Injector);

  /** Route data: received or issued cheques. */
  readonly direction = input.required<ChequeDirection>();
  /** Query parameters: due by a date (the alert's address), or what to show. */
  readonly due = input<string | null>(null);
  readonly show = input<string | null>(null);

  protected readonly tones = CHEQUE_TONES;
  protected readonly today = todayIso();
  protected readonly showValue = computed<Show>(() => (this.due() ? 'due' : this.show() === 'all' ? 'all' : 'open'));
  protected readonly dueDate = computed(() => this.due() ?? this.today);
  protected readonly shows = computed(() => (['open', 'due', 'all'] as const).map((value) => ({ value, label: this.i18n.t(`treasury.cheques.shows.${value}`) })));
  private readonly openStatus = computed(() => (this.direction() === 'incoming' ? 'InSafe' : 'Issued'));
  /** Open cheques: in the safe or issued; due by a date: those still open (deposited ones are at the bank already). */
  private readonly fixed = computed(() => {
    const show = this.showValue();
    const fixed: Record<string, string> = {};
    if (show !== 'all') fixed['status'] = this.openStatus();
    if (show === 'due') fixed['dueDate'] = `|${this.dueDate()}`;
    return fixed;
  });
  protected readonly canDeposit = computed(() => this.direction() === 'incoming' && this.session.can('tr.cheques.post', TREASURY_MODULE));

  protected readonly selection = signal<Row[]>([]);
  protected readonly chosenTotal = computed(() => this.selection().reduce((sum, c) => sum + c.amount, 0));
  protected readonly chosenCurrency = computed(() => depositable(this.selection()).currency);

  protected readonly depositing = signal(false);
  protected readonly busy = signal(false);
  protected readonly depositError = signal<string | null>(null);
  protected readonly depositForm = new FormGroup({
    bankAccountId: new FormControl<string | null>(null, [Validators.required]),
    date: new FormControl(todayIso(), { nonNullable: true, validators: [Validators.required] }),
  });

  // The list key comes from the route's data, so the source is made once the inputs are set (not while rendering).
  private source: ListSource<Row> | null = null;
  protected get list(): ListSource<Row> {
    return this.source!;
  }

  ngOnInit(): void {
    this.source = this.makeSource();
  }

  constructor() {
    effect(() => {
      this.fixed();
      untracked(() => this.selection.set([]));
    });
  }

  private makeSource(): ListSource<Row> {
    const columns = {
      number: { ltr: true, mobile: 'title' as const, width: '130px' },
      status: { type: 'custom' as const, mobile: 'status' as const, width: '140px' },
      dueDate: { type: 'custom' as const, mobile: 'meta' as const, width: '220px' },
      amount: { mobile: 'meta' as const },
      drawer: { mobile: 'subtitle' as const },
      payee: { mobile: 'subtitle' as const },
      currencyCode: { ltr: true, width: '90px' },
      sourceNumber: { ltr: true },
      branchId: { value: (r: Row & { branchId?: string }) => this.i18n.name(this.branches.branches().find((b) => b.id === r.branchId)) },
    };
    const key = this.direction() === 'incoming' ? 'tr.incomingCheques' : 'tr.outgoingCheques';
    const source = runInInjectionContext(this.injector, () => scopedListSource<Row>(key, this.fixed, { columns }));
    void source.load();
    return source;
  }

  protected isOpen(status: string): boolean {
    return status === 'InSafe' || status === 'Deposited' || status === 'Issued';
  }

  protected days(dueDate: string): number {
    return daysToDue(dueDate, this.today);
  }

  protected abs(value: number): number {
    return Math.abs(value);
  }

  protected setShow(show: Show): void {
    const queryParams = show === 'due' ? { due: this.dueDate(), show: null } : { due: null, show: show === 'open' ? null : show };
    void this.router.navigate([], { queryParams, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected setDue(date: string | null): void {
    void this.router.navigate([], { queryParams: { due: date ?? this.today, show: null }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected open(row: Row): void {
    void this.router.navigate(['/treasury/cheques', this.direction(), row.id]);
  }

  protected openDeposit(): void {
    const check = depositable(this.selection());
    if (!check.ok) {
      this.notify.info(this.selection().some((c) => c.status !== 'InSafe') ? 'treasury.cheques.onlyInSafe' : 'treasury.cheques.oneCurrency');
      return;
    }
    this.depositForm.reset({ bankAccountId: null, date: todayIso() });
    this.depositError.set(null);
    this.depositing.set(true);
  }

  protected async deposit(): Promise<void> {
    if (this.busy()) return;
    if (this.depositForm.invalid) {
      this.depositForm.markAllAsTouched();
      return;
    }
    const v = this.depositForm.getRawValue();
    const ids = this.selection().map((c) => c.id);
    this.busy.set(true);
    this.depositError.set(null);
    try {
      await this.api.depositCheques(ids, v.bankAccountId!, v.date);
      this.depositing.set(false);
      this.selection.set([]);
      this.lookups.invalidate('treasury');
      this.notify.success('treasury.cheques.deposited', { count: ids.length });
      await this.list.reload();
    } catch (failure) {
      this.depositError.set(this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }
}
