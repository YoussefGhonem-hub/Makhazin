import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TreasuryApi } from '../../core/api/api-treasury';
import type { ChequeEventDto, IncomingChequeDto, OutgoingChequeDto, TreasuryAccountDto } from '../../core/api/api-treasury.types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, MoneyPipe, TranslatePipe } from '../../core/i18n/pipes';
import { PageService } from '../../core/layout/page.service';
import { BranchContext } from '../../core/session/branch-context.service';
import { SessionService } from '../../core/session/session.service';
import { saveBlob } from '../../shared/data-grid/saved-filters';
import { Lookups } from '../../shared/lookups/lookups';
import { TreasuryAccountPicker } from '../../shared/pickers';
import { printBlob } from '../../shared/report/report-page';
import { MkButton } from '../../shared/ui/button';
import { todayIso } from '../../shared/ui/calendar';
import { Badge, StatusChip } from '../../shared/ui/chips';
import { MkDatePicker } from '../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../shared/ui/dialog';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { Page } from '../../shared/ui/page';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';
import { TicketCard } from '../../shared/ui/ticket-card';
import { CHEQUE_TONES, IncomingAction, OutgoingAction, daysToDue, incomingActions, outgoingActions } from './cheque-model';
import type { ChequeDirection } from './cheques-list.page';
import { JournalEntries } from './journal-entries';
import { TREASURY_MODULE } from './treasury.access';

type Step = IncomingAction | OutgoingAction;

/** What a step asks: a bank (deposit), a reason (bounce, required for cancel). */
const STEPS: Record<Step, { bank: boolean; reason: 'none' | 'optional' | 'required'; danger: boolean }> = {
  deposit: { bank: true, reason: 'none', danger: false },
  collect: { bank: false, reason: 'none', danger: false },
  bounce: { bank: false, reason: 'optional', danger: true },
  clear: { bank: false, reason: 'none', danger: false },
  cancel: { bank: false, reason: 'required', danger: true },
};

/**
 * One cheque, received or issued (ADR 0008): its details, the voucher it came with, its steps so far with their dates
 * and journal entries, and the next steps it can take — deposit at a bank, collect or bounce (back to the customer's
 * account), clear or cancel (back to the vendor's). An issued cheque prints on the bank's layout.
 */
@Component({
  selector: 'mk-cheque-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    DatePipe,
    DigitsPipe,
    MoneyPipe,
    Page,
    MkButton,
    Icon,
    StatusChip,
    Badge,
    TicketCard,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    MkDialog,
    MkDialogFooter,
    Field,
    MkInput,
    MkDatePicker,
    TreasuryAccountPicker,
    JournalEntries,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()" width="wide">
      @if (canPrint()) {
        <button mkActions type="button" mkButton="outlined" [loading]="printing()" (click)="print()"><mk-icon name="print" />{{ 'treasury.cheque.print' | t }}</button>
      }
      <ng-container ngProjectAs="[mkActions]">
      @for (step of steps(); track step) {
        <button mkActions type="button" [mkButton]="step === 'bounce' || step === 'cancel' ? 'outlined' : 'filled'" (click)="start(step)">{{ 'treasury.cheque.steps.' + step | t }}</button>
      }
      </ng-container>
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading">
          <div class="skeleton" aria-hidden="true"><mk-skeleton height="160px" radius="18px" /><mk-skeleton height="200px" radius="18px" /></div>
        </ng-template>
        <ng-template mkState="content">
          @if (cheque(); as c) {
            <div class="top">
              <section class="card" aria-labelledby="cheque-facts">
                <h2 id="cheque-facts" class="title">
                  <bdi dir="ltr">{{ c.number | mkDigits }}</bdi>
                  <mk-status-chip [tone]="tones[c.status] ?? 'outline'">{{ 'treasury.cheques.status.' + c.status | t }}</mk-status-chip>
                  @if (dueIn() !== null && open()) {
                    <mk-badge [tone]="dueIn()! < 0 ? 'danger' : dueIn()! <= 7 ? 'warning' : 'neutral'">
                      {{ (dueIn()! < 0 ? 'treasury.cheques.overdueBy' : dueIn() === 0 ? 'treasury.cheques.dueToday' : 'treasury.cheques.dueIn') | t: { count: abs(dueIn()!) } }}
                    </mk-badge>
                  }
                </h2>
                <dl class="facts">
                  <div><dt>{{ 'treasury.cheques.dueDate' | t }}</dt><dd>{{ c.dueDate | mkDate }}</dd></div>
                  <div><dt>{{ (incoming() ? 'treasury.cheques.receivedOn' : 'treasury.cheques.issuedOn') | t }}</dt><dd>{{ issued() | mkDate }}</dd></div>
                  @if (incomingCheque(); as i) {
                    <div><dt>{{ 'treasury.cheques.bank' | t }}</dt><dd dir="auto">{{ i.bankName ?? '—' }}</dd></div>
                    <div><dt>{{ 'treasury.cheques.drawer' | t }}</dt><dd dir="auto">{{ i.drawer ?? '—' }}</dd></div>
                    @if (i.endorsement) {
                      <div><dt>{{ 'treasury.cheques.endorsement' | t }}</dt><dd dir="auto">{{ i.endorsement }}</dd></div>
                    }
                    <div><dt>{{ 'treasury.cheques.heldIn' | t }}</dt><dd>{{ accountName(i.holdingAccountId) }}</dd></div>
                    @if (i.depositAccountId) {
                      <div><dt>{{ 'treasury.cheques.depositedAt' | t }}</dt><dd>{{ accountName(i.depositAccountId) }}</dd></div>
                    }
                    @if (i.bounceReason) {
                      <div class="wide"><dt>{{ 'treasury.cheques.bounceReason' | t }}</dt><dd class="bad" dir="auto">{{ i.bounceReason }}</dd></div>
                    }
                  }
                  @if (outgoingCheque(); as o) {
                    <div><dt>{{ 'treasury.cheques.payee' | t }}</dt><dd dir="auto">{{ o.payee ?? '—' }}</dd></div>
                    <div><dt>{{ 'treasury.cheques.bankAccount' | t }}</dt><dd>{{ accountName(o.bankAccountId) }}</dd></div>
                    @if (o.cancelReason) {
                      <div class="wide"><dt>{{ 'treasury.cheques.cancelReason' | t }}</dt><dd class="bad" dir="auto">{{ o.cancelReason }}</dd></div>
                    }
                  }
                  <div>
                    <dt>{{ 'treasury.cheques.voucher' | t }}</dt>
                    <dd>
                      @if (voucherRoute(); as route) {
                        <a [routerLink]="route"><bdi dir="ltr">{{ c.sourceNumber ?? '' | mkDigits }}</bdi></a>
                      } @else {
                        <bdi dir="ltr">{{ c.sourceNumber ?? '—' | mkDigits }}</bdi>
                      }
                    </dd>
                  </div>
                  @if (c.partnerId && canPartners()) {
                    <div><dt>{{ (incoming() ? 'treasury.cheques.customer' : 'treasury.cheques.vendor') | t }}</dt><dd><a [routerLink]="['/partners', c.partnerId]" [queryParams]="{ tab: 'ledger' }">{{ 'treasury.cheques.openLedger' | t }}</a></dd></div>
                  }
                </dl>
              </section>
              <mk-ticket-card pine>
                <span class="label">{{ 'treasury.voucher.amount' | t }}</span>
                <bdi dir="ltr" class="mk-num big">{{ c.amount | mkMoney: c.currencyCode }}</bdi>
                @if (c.currencyCode !== base()) {
                  <span class="small"><bdi dir="ltr" class="mk-num">{{ c.amountBase | mkMoney: base() }}</bdi></span>
                }
                <div mkStub class="stub">{{ 'treasury.cheque.next.' + (steps().length ? c.status : 'done') | t }}</div>
              </mk-ticket-card>
            </div>

            <div class="below">
              <section class="card" aria-labelledby="events-title">
                <h3 id="events-title">{{ 'treasury.cheque.history' | t }}</h3>
                <ol class="events">
                  @for (e of events(); track $index) {
                    <li>
                      <span class="dot" [attr.data-tone]="tones[e.toStatus] ?? 'outline'" aria-hidden="true"></span>
                      <span class="what">{{ 'treasury.cheques.status.' + e.toStatus | t }}</span>
                      <span class="muted">{{ e.date | mkDate }}</span>
                      @if (e.accountId) { <span class="muted">· {{ accountName(e.accountId) }}</span> }
                      @if (e.reason) { <span class="reason" dir="auto">«{{ e.reason }}»</span> }
                    </li>
                  }
                </ol>
              </section>
              @if (c.ledgerEntries.length) {
                <mk-journal-entries [entries]="c.ledgerEntries" [currency]="c.currencyCode" />
              }
            </div>

            <mk-dialog [(visible)]="stepping" [header]="step() ? ('treasury.cheque.steps.' + step() | t) : null" width="30rem">
              <form id="step-form" class="dialog-form" [formGroup]="stepForm" (ngSubmit)="run()" novalidate>
                @if (step(); as s) {
                  <p class="muted">{{ 'treasury.cheque.help.' + s | t }}</p>
                  @if (needs().bank) {
                    <mk-field for="s-bank" [label]="'treasury.cheques.bankAccount' | t" [control]="stepForm.controls.bankAccountId" required>
                      <mk-treasury-account-picker inputId="s-bank" formControlName="bankAccountId" kind="BankAccount" [currency]="c.currencyCode" [companyId]="c.companyId" />
                    </mk-field>
                  }
                  <mk-field for="s-date" [label]="'treasury.cheque.date' | t" [control]="stepForm.controls.date" required>
                    <mk-date-picker inputId="s-date" formControlName="date" [clearable]="false" />
                  </mk-field>
                  @if (needs().reason !== 'none') {
                    <mk-field for="s-reason" [label]="'treasury.cheque.reason' | t" [control]="stepForm.controls.reason" [required]="needs().reason === 'required'">
                      <textarea mkInput autosize id="s-reason" formControlName="reason" rows="2" dir="auto"></textarea>
                    </mk-field>
                  }
                }
                @if (stepError(); as message) {
                  <p class="error" role="alert">{{ message }}</p>
                }
              </form>
              <ng-container mkDialogFooter>
                <button type="button" mkButton="text" (click)="stepping.set(false)">{{ 'common.cancel' | t }}</button>
                <button type="submit" form="step-form" [mkButton]="needs().danger ? 'danger' : 'filled'" [loading]="busy()">{{ step() ? ('treasury.cheque.steps.' + step() | t) : '' }}</button>
              </ng-container>
            </mk-dialog>
          }
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styles: `
    .skeleton { display: grid; gap: 16px; }
    .card { display: grid; gap: 12px; align-content: start; padding: 18px 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); }
    :host-context([data-density='desktop']) .card { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .top { display: grid; gap: 16px; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); margin-block-end: 16px; }
    @media (max-width: 840px) { .top { grid-template-columns: minmax(0, 1fr); } }
    .title { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 0; font: var(--mk-title-l); }
    .facts { display: grid; gap: 10px 24px; grid-template-columns: repeat(auto-fill, minmax(min(200px, 100%), 1fr)); margin: 0; }
    .facts .wide { grid-column: 1 / -1; }
    dt { color: var(--mk-on-surface-variant); font: var(--mk-label-m); }
    dd { margin: 2px 0 0; font: var(--mk-body-m); }
    a { color: var(--mk-primary); }
    mk-ticket-card .label { display: block; font: var(--mk-label-l); opacity: 0.85; }
    mk-ticket-card .big { display: block; margin-block: 6px 2px; font: var(--mk-headline-m); }
    mk-ticket-card .small { font: var(--mk-body-s); opacity: 0.85; }
    .stub { font: var(--mk-body-s); }
    .below { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(min(380px, 100%), 1fr)); }
    h3 { margin: 0; font: var(--mk-title-s); }
    .events { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
    .events li { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; font: var(--mk-body-m); }
    .dot { inline-size: 10px; block-size: 10px; border-radius: 50%; background: var(--mk-outline); }
    .dot[data-tone='primary'] { background: var(--mk-primary); }
    .dot[data-tone='secondary'] { background: var(--mk-secondary); }
    .dot[data-tone='tertiary'] { background: var(--mk-tertiary); }
    .dot[data-tone='error'] { background: var(--mk-error); }
    .what { font-weight: 600; }
    .reason { color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .muted { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .bad, .error { margin: 0; color: var(--mk-error); }
    .error { font: var(--mk-body-s); }
    .dialog-form { display: grid; gap: 14px; }
  `,
})
export class ChequePage {
  private readonly api = inject(TreasuryApi);
  private readonly lookups = inject(Lookups);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly page = inject(PageService);
  private readonly i18n = inject(I18n);

  /** Route data: received or issued. */
  readonly direction = input.required<ChequeDirection>();
  readonly id = input.required<string>();

  protected readonly tones = CHEQUE_TONES;
  protected readonly cheque = signal<IncomingChequeDto | OutgoingChequeDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.cheque() ? 'content' : 'loading'));
  protected readonly accounts = signal<TreasuryAccountDto[]>([]);

  protected readonly incoming = computed(() => this.direction() === 'incoming');
  protected readonly incomingCheque = computed(() => (this.incoming() ? (this.cheque() as IncomingChequeDto | null) : null));
  protected readonly outgoingCheque = computed(() => (this.incoming() ? null : (this.cheque() as OutgoingChequeDto | null)));
  protected readonly issued = computed(() => this.incomingCheque()?.receivedOn ?? this.outgoingCheque()?.issuedOn ?? null);
  protected readonly title = computed(() => {
    const c = this.cheque();
    return c ? this.i18n.t(`treasury.cheque.title.${this.direction()}`, { number: c.number }) : null;
  });
  protected readonly base = computed(() => this.branches.companies().find((c) => c.id === this.cheque()?.companyId)?.baseCurrency ?? 'EGP');
  protected readonly open = computed(() => ['InSafe', 'Deposited', 'Issued'].includes(this.cheque()?.status ?? ''));
  protected readonly dueIn = computed(() => {
    const c = this.cheque();
    return c ? daysToDue(c.dueDate, todayIso()) : null;
  });
  protected readonly steps = computed<Step[]>(() => {
    const c = this.cheque();
    if (!c) return [];
    const steps: Step[] = this.incomingCheque() ? incomingActions(this.incomingCheque()!.status) : outgoingActions(this.outgoingCheque()!.status);
    return steps.filter((s) => this.session.can(s === 'cancel' ? 'tr.cheques.cancel' : 'tr.cheques.post', TREASURY_MODULE));
  });
  protected readonly canPrint = computed(() => !this.incoming() && !!this.cheque() && this.session.can('tr.cheques.print', TREASURY_MODULE));
  protected readonly canPartners = computed(() => this.session.can('bp.ledger.view', 'partners'));
  protected readonly events = computed<ChequeEventDto[]>(() => [...(this.cheque()?.events ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  protected readonly voucherRoute = computed(() => {
    const c = this.cheque();
    if (!c) return null;
    const receipt = c.sourceType === 'tr.receipt';
    const resource = receipt ? 'tr.receipts.view' : 'tr.payments.view';
    if (!['tr.receipt', 'tr.payment'].includes(c.sourceType) || !this.session.can(resource, TREASURY_MODULE)) return null;
    return [receipt ? '/treasury/receipts' : '/treasury/payments', c.sourceId];
  });

  protected readonly step = signal<Step | null>(null);
  protected readonly needs = computed(() => STEPS[this.step() ?? 'collect']);
  protected readonly stepping = signal(false);
  protected readonly busy = signal(false);
  protected readonly printing = signal(false);
  protected readonly stepError = signal<string | null>(null);
  protected readonly stepForm = new FormGroup({
    bankAccountId: new FormControl<string | null>(null),
    date: new FormControl(todayIso(), { nonNullable: true, validators: [Validators.required] }),
    reason: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(500)] }),
  });

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
    effect(() => {
      const title = this.title();
      if (title) untracked(() => this.page.setTitle(title));
    });
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      const id = this.id();
      const cheque = this.incoming() ? await this.api.incomingCheque(id) : await this.api.outgoingCheque(id);
      this.cheque.set(cheque);
      this.accounts.set(await this.lookups.treasuryAccounts(cheque.companyId).catch(() => []));
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  protected accountName(id: string): string {
    const account = this.accounts().find((a) => a.id === id);
    return account ? `${account.code} · ${this.i18n.name(account)}` : '—';
  }

  protected abs(value: number): number {
    return Math.abs(value);
  }

  protected start(step: Step): void {
    const needs = STEPS[step];
    this.step.set(step);
    this.stepError.set(null);
    this.stepForm.reset({ bankAccountId: null, date: todayIso(), reason: '' });
    this.stepForm.controls.bankAccountId.setValidators(needs.bank ? [Validators.required] : []);
    this.stepForm.controls.reason.setValidators(needs.reason === 'required' ? [Validators.required, Validators.maxLength(500)] : [Validators.maxLength(500)]);
    this.stepForm.controls.bankAccountId.updateValueAndValidity();
    this.stepForm.controls.reason.updateValueAndValidity();
    this.stepping.set(true);
  }

  protected async run(): Promise<void> {
    const step = this.step();
    const c = this.cheque();
    if (!step || !c || this.busy()) return;
    if (this.stepForm.invalid) {
      this.stepForm.markAllAsTouched();
      return;
    }
    const v = this.stepForm.getRawValue();
    const reason = v.reason.trim() || null;
    this.busy.set(true);
    this.stepError.set(null);
    try {
      let updated: IncomingChequeDto | OutgoingChequeDto;
      switch (step) {
        case 'deposit':
          updated = (await this.api.depositCheques([c.id], v.bankAccountId!, v.date))[0] ?? (await this.api.incomingCheque(c.id));
          break;
        case 'collect':
          updated = await this.api.collectCheque(c.id, v.date);
          break;
        case 'bounce':
          updated = await this.api.bounceCheque(c.id, v.date, reason);
          break;
        case 'clear':
          updated = await this.api.clearCheque(c.id, v.date);
          break;
        default:
          updated = await this.api.cancelCheque(c.id, v.date, reason ?? '');
      }
      this.cheque.set(updated);
      this.stepping.set(false);
      this.lookups.invalidate('treasury');
      this.notify.success(`treasury.cheque.done.${step}`, { number: c.number });
    } catch (failure) {
      this.stepError.set(this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }

  protected async print(): Promise<void> {
    const c = this.cheque();
    if (!c) return;
    this.printing.set(true);
    try {
      const file = await this.api.chequePdf(c.id);
      if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches) saveBlob(file.blob, file.fileName ?? `cheque-${c.number}.pdf`);
      else printBlob(file.blob);
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.printing.set(false);
    }
  }
}
