import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { TreasuryApi } from '../../core/api/api-treasury';
import type { SaveTransferRequest, TreasuryAccountDto, TreasuryTransferDto } from '../../core/api/api-treasury.types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { roundTo } from '../../core/i18n/format';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, MoneyPipe, RatePipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { CanDirective } from '../../core/session/can.directive';
import { SessionService } from '../../core/session/session.service';
import { ApprovalHistory } from '../../shared/document/approval-history';
import { Attachments } from '../../shared/document/attachments';
import { Chatter } from '../../shared/document/chatter';
import { DocumentActions } from '../../shared/document/document-actions';
import { DocumentLinks } from '../../shared/document/document-links';
import { DocumentPage } from '../../shared/document/document-page';
import { displayNumber } from '../../shared/document/lifecycle';
import { HasUnsavedChanges, warnBeforeUnload } from '../../shared/forms/unsaved-changes';
import { Lookups } from '../../shared/lookups/lookups';
import { ExchangeRateField, TreasuryAccountPicker } from '../../shared/pickers';
import { MkButton } from '../../shared/ui/button';
import { todayIso } from '../../shared/ui/calendar';
import { MkDatePicker } from '../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../shared/ui/dialog';
import { Field } from '../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../shared/ui/form/form-layout';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { MkNumberInput } from '../../shared/ui/number-input';
import { SaveBar } from '../../shared/ui/save-bar';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate } from '../../shared/ui/state-switcher';
import { MkSwitch } from '../../shared/ui/switch';
import { TicketCard } from '../../shared/ui/ticket-card';
import { dirtyCounter } from '../../shared/util/loadable';
import { documentState, focusFirstError } from './document-state';
import { JournalEntries } from './journal-entries';
import { TREASURY_DOCUMENTS, TREASURY_MODULE } from './treasury.access';

const CONFIG = TREASURY_DOCUMENTS.transfers;

/** What arrives at the target, at the two rates (base per unit), when the accounts' currencies differ. */
export function arriving(amount: number, fromRate: number, toRate: number, decimals: number): number {
  return toRate > 0 ? roundTo((amount * fromRate) / toRate, decimals) : 0;
}

/**
 * A transfer between cash boxes and banks (TRF): straight into the target, or through cash in transit (the default
 * between branches) with a second step when the money arrives; between currencies, what arrives and each side's rate,
 * the difference going to realized exchange.
 */
@Component({
  selector: 'mk-transfer-page',
  imports: [
    ReactiveFormsModule,
    TranslatePipe,
    DatePipe,
    MoneyPipe,
    RatePipe,
    CanDirective,
    DocumentPage,
    DocumentActions,
    DocumentLinks,
    ApprovalHistory,
    Attachments,
    Chatter,
    FormSection,
    Field,
    EnterNext,
    MkInput,
    MkNumberInput,
    MkSwitch,
    MkDatePicker,
    MkDialog,
    MkDialogFooter,
    MkButton,
    Icon,
    TicketCard,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    TreasuryAccountPicker,
    ExchangeRateField,
    JournalEntries,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-state-switcher [state]="state.state()" [errorMessage]="state.loadError()" (retry)="state.load()">
      <ng-template mkState="loading">
        <div class="skeleton" aria-hidden="true"><mk-skeleton width="220px" height="28px" /><mk-skeleton height="220px" radius="18px" /></div>
      </ng-template>
      <ng-template mkState="content">
        <mk-document-page [number]="state.number()" [status]="state.status()" [approval]="state.typeInfo()?.supportsApproval ?? true">
          <ng-container mkDocActions>
            @if (awaiting()) {
              <button *mkCan="'tr.transfers.post'; module: MODULE" type="button" mkButton="filled" (click)="receiving.set(true)"><mk-icon name="check-circle" />{{ 'treasury.transfer.receive' | t }}</button>
            }
            @if (state.doc(); as d) {
              <mk-document-actions
                typeKey="tr.transfer"
                [documentId]="d.id"
                [status]="d.status"
                [number]="state.number()"
                resource="tr.transfers"
                [module]="MODULE"
                [supportsApproval]="state.typeInfo()?.supportsApproval ?? true"
                [supportsPosting]="state.typeInfo()?.supportsPosting ?? true"
                [supportsCancellation]="state.typeInfo()?.supportsCancellation ?? true"
                [canDecide]="state.canDecide()"
                [beforeAction]="saveFirst"
                (changed)="afterLifecycle()"
                (deleted)="leave()"
                (activity)="chatter()?.reload()"
              />
            }
          </ng-container>
          <ng-container mkSmartButtons>
            @if (state.doc()?.reversalOfId) {
              <span class="note"><mk-icon name="undo" [size]="16" />{{ 'treasury.documents.isReversal' | t }}</span>
            }
            <mk-document-links [groups]="state.links()" />
          </ng-container>

          <form mkDocHeader class="header-form" [formGroup]="form" (ngSubmit)="save()" mkEnterNext novalidate>
            @if (state.conflict()) {
              <div class="banner" role="alert">
                <mk-icon name="exclamation-triangle" [size]="18" /><span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
                <button type="button" mkButton="text" size="sm" (click)="state.load()">{{ 'common.reload' | t }}</button>
              </div>
            }
            @if (state.doc()?.cancellationReason; as reason) {
              <div class="banner info"><mk-icon name="info-circle" [size]="18" /><span>{{ 'treasury.documents.cancelledBecause' | t: { reason } }}</span></div>
            }
            @if (awaiting()) {
              <div class="banner warn" role="status"><mk-icon name="clock" [size]="18" /><span>{{ 'treasury.transfer.awaiting' | t }}</span></div>
            } @else if (state.doc()?.receivedOn; as on) {
              <div class="banner ok" role="status"><mk-icon name="check-circle" [size]="18" /><span>{{ 'treasury.transfer.receivedOn' | t: { date: (on | mkDate) } }}</span></div>
            }
            <mk-form-section [title]="'treasury.transfer.header' | t">
              <mk-field for="t-date" [label]="'treasury.documents.date' | t" [control]="form.controls.documentDate" required>
                <mk-date-picker inputId="t-date" formControlName="documentDate" [readonly]="!state.editable()" [clearable]="false" />
              </mk-field>
              <mk-field for="t-from" [label]="'treasury.transfer.from' | t" [control]="form.controls.fromAccountId" required>
                <mk-treasury-account-picker inputId="t-from" formControlName="fromAccountId" purpose="pay" [readonly]="!state.editable()" (picked)="from.set($event)" />
              </mk-field>
              <mk-field for="t-to" [label]="'treasury.transfer.to' | t" [control]="form.controls.toAccountId" required>
                <mk-treasury-account-picker inputId="t-to" formControlName="toAccountId" purpose="receive" [companyId]="from()?.companyId ?? null" [readonly]="!state.editable()" (picked)="to.set($event)" />
              </mk-field>
              <mk-field for="t-amount" [label]="'treasury.transfer.amount' | t: { currency: fromCurrency() }" [control]="form.controls.amount" required>
                <mk-number-input inputId="t-amount" formControlName="amount" [min]="0" [fractionDigits]="2" [minFractionDigits]="2" [readonly]="!state.editable()" />
              </mk-field>
              @if (fromForeign()) {
                <mk-field for="t-rate" [label]="'treasury.transfer.fromRate' | t: { currency: fromCurrency() }" [control]="form.controls.exchangeRate">
                  <mk-exchange-rate inputId="t-rate" formControlName="exchangeRate" [currency]="fromCurrency()" [date]="form.controls.documentDate.value" [companyId]="companyId()" [baseCurrency]="base()" [readonly]="!state.editable()" [keep]="!state.isNew()" />
                </mk-field>
              }
              @if (twoCurrencies()) {
                @if (toForeign()) {
                  <mk-field for="t-to-rate" [label]="'treasury.transfer.toRate' | t: { currency: toCurrency() }" [control]="form.controls.toRate">
                    <mk-exchange-rate inputId="t-to-rate" formControlName="toRate" [currency]="toCurrency()" [date]="form.controls.documentDate.value" [companyId]="companyId()" [baseCurrency]="base()" [readonly]="!state.editable()" [keep]="!state.isNew()" />
                  </mk-field>
                }
                <mk-field for="t-to-amount" [label]="'treasury.transfer.toAmount' | t: { currency: toCurrency() }" [hint]="'treasury.transfer.toAmountHint' | t: { amount: (suggested() | mkMoney: toCurrency()) }" [control]="form.controls.toAmount">
                  <mk-number-input inputId="t-to-amount" formControlName="toAmount" [min]="0" [fractionDigits]="2" [minFractionDigits]="2" [readonly]="!state.editable()" [placeholder]="(suggested() | mkMoney: toCurrency())" />
                </mk-field>
              }
              <mk-field for="t-transit" [label]="'treasury.transfer.inTransitLabel' | t" [hint]="'treasury.transfer.inTransitHint' | t">
                <label class="mk-check-row">
                  <mk-switch inputId="t-transit" formControlName="useInTransit" />
                  {{ (form.controls.useInTransit.value ? 'treasury.transfer.viaTransit' : 'treasury.transfer.direct') | t }}
                </label>
              </mk-field>
              <mk-field for="t-reference" [label]="'treasury.documents.reference' | t" [control]="form.controls.reference">
                <input mkInput id="t-reference" formControlName="reference" [readonly]="!state.editable()" dir="auto" autocomplete="off" />
              </mk-field>
              <mk-field class="wide" for="t-description" [label]="'treasury.documents.description' | t" [control]="form.controls.description">
                <input mkInput id="t-description" formControlName="description" [readonly]="!state.editable()" dir="auto" />
              </mk-field>
              <mk-field class="wide" for="t-notes" [label]="'treasury.documents.notes' | t" [control]="form.controls.notes">
                <textarea mkInput autosize id="t-notes" formControlName="notes" rows="2" [readonly]="!state.editable()" dir="auto"></textarea>
              </mk-field>
            </mk-form-section>
          </form>

          <mk-ticket-card mkDocTotals pine>
            <dl class="lines">
              <div class="line"><dt>{{ 'treasury.transfer.leaves' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ amount() | mkMoney: fromCurrency() }}</bdi></dd></div>
              @if (twoCurrencies()) {
                <div class="line"><dt>{{ 'treasury.transfer.rates' | t }}</dt><dd><bdi dir="ltr">{{ rate() | mkRate }} / {{ toRateValue() | mkRate }}</bdi></dd></div>
              }
              @if (fx()) {
                <div class="line"><dt>{{ (fx() > 0 ? 'treasury.transfer.fxGain' : 'treasury.transfer.fxLoss') | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ fx() | mkMoney: base() }}</bdi></dd></div>
              }
            </dl>
            <div mkStub class="grand">
              <span>{{ 'treasury.transfer.arrives' | t }}</span>
              <bdi dir="ltr" class="mk-num value">{{ arrives() | mkMoney: toCurrency() }}</bdi>
            </div>
          </mk-ticket-card>

          <div mkDocBelow class="below">
            @if (state.doc(); as d) {
              @if (d.ledgerEntries.length) {
                <mk-journal-entries [entries]="d.ledgerEntries" [currency]="d.currencyCode" />
              }
            }
            @if (state.approvals().length) {
              <mk-approval-history [requests]="state.approvals()" [currency]="base()" />
            }
          </div>

          <div mkChatter class="aside">
            @if (state.doc(); as d) {
              <mk-attachments entityType="tr.transfer" [entityId]="d.id" [readonly]="d.status === 'Cancelled'" (changed)="chatter()?.reload()" />
              <mk-chatter #timeline entityType="tr.transfer" [entityId]="d.id" />
            } @else {
              <p class="aside-hint">{{ 'treasury.documents.saveFirst' | t }}</p>
            }
          </div>
        </mk-document-page>

        <mk-save-bar
          [visible]="state.editable() && (state.isNew() || dirty.count() > 0 || state.saveStatus() !== 'idle')"
          [dirty]="dirty.count()"
          [status]="state.saveStatus()"
          [error]="state.saveError()"
          [failures]="state.failures()"
          [label]="state.isNew() ? ('treasury.documents.newLabel' | t) : null"
          [saveLabel]="state.isNew() ? ('common.create' | t) : null"
          (save)="save()"
          (discard)="discard()"
        />

        <mk-dialog [(visible)]="receiving" [header]="'treasury.transfer.receive' | t" width="30rem">
          <form id="receive-form" class="dialog-form" [formGroup]="receiveForm" (ngSubmit)="receive()" novalidate>
            <p class="muted">{{ 'treasury.transfer.receiveHelp' | t }}</p>
            <mk-field for="r-date" [label]="'treasury.transfer.receivedDate' | t" [control]="receiveForm.controls.date" required>
              <mk-date-picker inputId="r-date" formControlName="date" [clearable]="false" [min]="state.doc()?.documentDate ?? null" />
            </mk-field>
            <mk-field for="r-notes" [label]="'treasury.documents.notes' | t" [control]="receiveForm.controls.notes">
              <textarea mkInput autosize id="r-notes" formControlName="notes" rows="2" dir="auto"></textarea>
            </mk-field>
            @if (receiveError(); as message) {
              <p class="error" role="alert">{{ message }}</p>
            }
          </form>
          <ng-container mkDialogFooter>
            <button type="button" mkButton="text" (click)="receiving.set(false)">{{ 'common.cancel' | t }}</button>
            <button type="submit" form="receive-form" mkButton="filled" [loading]="busy()">{{ 'treasury.transfer.receive' | t }}</button>
          </ng-container>
        </mk-dialog>
      </ng-template>
    </mk-state-switcher>
  `,
  styles: `
    :host { display: block; }
    .skeleton { display: grid; gap: 16px; padding: 24px; }
    .header-form, .below { display: grid; gap: 12px; }
    .banner { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: var(--mk-field-radius); background: var(--mk-danger); color: var(--mk-on-danger); font: var(--mk-body-m); }
    .banner span { flex: 1; }
    .banner.info { background: var(--mk-info); color: var(--mk-on-info); }
    .banner.warn { background: var(--mk-tertiary-container); color: var(--mk-on-tertiary-container); }
    .banner.ok { background: var(--mk-success); color: var(--mk-on-success); }
    .note { display: inline-flex; align-items: center; gap: 6px; padding: 4px 12px; border-radius: 999px; background: var(--mk-tertiary-container); color: var(--mk-on-tertiary-container); font: var(--mk-label-l); }
    .lines { display: grid; gap: 8px; margin: 0; }
    .line { display: flex; justify-content: space-between; gap: 12px; font: var(--mk-body-m); }
    dd { margin: 0; }
    .grand { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; font: var(--mk-title-s); }
    .grand .value { font: var(--mk-headline-s); }
    .aside { display: grid; gap: 24px; align-content: start; }
    .aside-hint, .muted { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .dialog-form { display: grid; gap: 14px; }
    .error { margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class TransferPage implements HasUnsavedChanges {
  private readonly api = inject(TreasuryApi);
  private readonly lookups = inject(Lookups);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  protected readonly chatter = viewChild<Chatter>('timeline');

  readonly id = input<string | null>(null);
  /** Query parameters of a new transfer: the two accounts. */
  readonly fromAccount = input<string | null>(null);
  readonly toAccount = input<string | null>(null);

  protected readonly MODULE = TREASURY_MODULE;
  protected readonly form = new FormGroup({
    documentDate: new FormControl(todayIso(), { nonNullable: true, validators: [Validators.required] }),
    fromAccountId: new FormControl<string | null>(null, [Validators.required]),
    toAccountId: new FormControl<string | null>(null, [Validators.required]),
    amount: new FormControl<number | null>(null, [Validators.required, Validators.min(0.01)]),
    exchangeRate: new FormControl<number | null>(1),
    toRate: new FormControl<number | null>(1),
    toAmount: new FormControl<number | null>(null, [Validators.min(0)]),
    useInTransit: new FormControl(false, { nonNullable: true }),
    description: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(500)] }),
    reference: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(100)] }),
    notes: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(2000)] }),
  });
  protected readonly dirty = dirtyCounter(this.form);
  private readonly tick = signal(0);
  private leaving = false;

  protected readonly state = documentState<TreasuryTransferDto>({
    id: computed(() => this.id()),
    type: () => CONFIG.type,
    resource: () => CONFIG.resource,
    load: (id) => this.api.transfer(id),
    apply: (doc) => this.apply(doc),
    startNew: () => this.startNew(),
    newTitle: () => this.i18n.t('treasury.transfer.newTitle'),
  });

  protected readonly from = signal<TreasuryAccountDto | null>(null);
  protected readonly to = signal<TreasuryAccountDto | null>(null);
  private readonly value = computed(() => (this.tick(), this.form.getRawValue()));
  protected readonly companyId = computed(() => this.state.doc()?.companyId ?? this.from()?.companyId ?? this.branches.company()?.id ?? null);
  protected readonly base = computed(() => this.branches.companies().find((c) => c.id === this.companyId())?.baseCurrency ?? this.branches.company()?.baseCurrency ?? 'EGP');
  protected readonly fromCurrency = computed(() => this.state.doc()?.currencyCode ?? this.from()?.currencyCode ?? this.base());
  protected readonly toCurrency = computed(() => this.state.doc()?.toCurrencyCode ?? this.to()?.currencyCode ?? this.fromCurrency());
  protected readonly twoCurrencies = computed(() => this.fromCurrency() !== this.toCurrency());
  protected readonly fromForeign = computed(() => this.fromCurrency() !== this.base());
  protected readonly toForeign = computed(() => this.toCurrency() !== this.base());
  protected readonly amount = computed(() => this.value().amount ?? 0);
  protected readonly rate = computed(() => (this.fromForeign() ? (this.value().exchangeRate ?? 0) : 1));
  protected readonly toRateValue = computed(() => (this.toForeign() ? (this.value().toRate ?? 0) : 1));
  protected readonly suggested = computed(() => (this.twoCurrencies() ? arriving(this.amount(), this.rate(), this.toRateValue(), 2) : this.amount()));
  protected readonly arrives = computed(() => {
    const doc = this.state.doc();
    if (doc && !this.state.editable()) return doc.toAmount;
    return this.twoCurrencies() ? (this.value().toAmount ?? this.suggested()) : this.amount();
  });
  protected readonly fx = computed(() => {
    const doc = this.state.doc();
    if (doc && !this.state.editable()) return doc.fxDifference;
    return this.twoCurrencies() ? roundTo(this.arrives() * this.toRateValue() - this.amount() * this.rate(), 2) : 0;
  });
  protected readonly awaiting = computed(() => {
    const d = this.state.doc();
    return !!d && d.status === 'Posted' && d.useInTransit && !d.receivedOn && !d.reversalOfId;
  });

  protected readonly receiving = signal(false);
  protected readonly busy = signal(false);
  protected readonly receiveError = signal<string | null>(null);
  protected readonly receiveForm = new FormGroup({
    date: new FormControl(todayIso(), { nonNullable: true, validators: [Validators.required] }),
    notes: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(500)] }),
  });

  constructor() {
    warnBeforeUnload(() => this.hasUnsavedChanges());
    this.form.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
    // Between branches the money goes through cash in transit, unless the user says otherwise.
    effect(() => {
      const from = this.from();
      const to = this.to();
      untracked(() => {
        const transit = this.form.controls.useInTransit;
        if (from && to && this.state.editable() && !transit.dirty) transit.setValue(from.branchId !== to.branchId);
      });
    });
    effect(() => {
      if (this.receiving()) untracked(() => this.receiveForm.reset({ date: todayIso(), notes: '' }));
    });
  }

  hasUnsavedChanges(): boolean {
    return !this.leaving && this.state.editable() && this.dirty.count() > 0;
  }

  private startNew(): void {
    this.leaving = false;
    this.form.reset({ documentDate: todayIso(), fromAccountId: this.fromAccount(), toAccountId: this.toAccount(), amount: null, exchangeRate: 1, toRate: 1, toAmount: null, useInTransit: false, description: '', reference: '', notes: '' });
    this.form.enable({ emitEvent: false });
    this.from.set(null);
    this.to.set(null);
    void this.resolve();
    this.dirty.markPristine();
  }

  private apply(doc: TreasuryTransferDto): void {
    this.leaving = false;
    this.form.reset({
      documentDate: doc.documentDate,
      fromAccountId: doc.fromAccountId,
      toAccountId: doc.toAccountId,
      amount: doc.amount,
      exchangeRate: doc.exchangeRate,
      toRate: doc.toRate,
      toAmount: doc.toCurrencyCode !== doc.currencyCode ? doc.toAmount : null,
      useInTransit: doc.useInTransit,
      description: doc.description ?? '',
      reference: doc.reference ?? '',
      notes: doc.notes ?? '',
    });
    this.form.controls.useInTransit.markAsDirty();
    if (doc.status === 'Draft' && this.session.can('tr.transfers.edit', TREASURY_MODULE)) this.form.enable({ emitEvent: false });
    else this.form.disable({ emitEvent: false });
    void this.resolve();
    this.dirty.markPristine();
  }

  /** The two accounts' records (currencies, branches) for the ids in the form. */
  private async resolve(): Promise<void> {
    const v = this.form.getRawValue();
    const list = await this.lookups.treasuryAccounts(this.branches.company()?.id).catch(() => [] as TreasuryAccountDto[]);
    const find = async (id: string | null) => (id ? (list.find((a) => a.id === id) ?? (await this.api.account(id).catch(() => null))) : null);
    this.from.set(await find(v.fromAccountId));
    this.to.set(await find(v.toAccountId));
  }

  private body(): SaveTransferRequest {
    const v = this.form.getRawValue();
    return {
      documentDate: v.documentDate,
      fromAccountId: v.fromAccountId ?? '',
      toAccountId: v.toAccountId ?? '',
      amount: v.amount ?? 0,
      exchangeRate: this.fromForeign() ? v.exchangeRate : null,
      toRate: this.twoCurrencies() && this.toForeign() ? v.toRate : null,
      toAmount: this.twoCurrencies() ? v.toAmount : null,
      useInTransit: v.useInTransit,
      description: v.description.trim() || null,
      reference: v.reference.trim() || null,
      notes: v.notes.trim() || null,
      rowVersion: this.state.doc()?.rowVersion ?? null,
    };
  }

  protected async save(): Promise<boolean> {
    if (!this.state.editable()) return true;
    const v = this.form.getRawValue();
    if (this.form.invalid || v.fromAccountId === v.toAccountId) {
      this.form.markAllAsTouched();
      this.state.invalid(this.i18n.t(v.fromAccountId && v.fromAccountId === v.toAccountId ? 'treasury.errors.TR_SAME_ACCOUNT' : 'errors.VALIDATION_FAILED'));
      focusFirstError('mk-transfer-page');
      return false;
    }
    const current = this.state.doc();
    const saved = await this.state.save(this.form, () => (current ? this.api.updateTransfer(current.id, this.body()) : this.api.createTransfer(this.body())));
    if (!saved) return false;
    if (!current) {
      this.leaving = true;
      this.notify.success('treasury.documents.created', { number: displayNumber(saved) });
      await this.router.navigate([CONFIG.url, saved.id], { replaceUrl: true });
    } else {
      this.state.doc.set(saved);
      this.apply(saved);
      this.notify.success('treasury.documents.saved', { number: displayNumber(saved) });
    }
    return true;
  }

  protected readonly saveFirst = async (): Promise<boolean> => (!this.state.editable() || this.dirty.count() === 0 ? true : this.save());

  protected discard(): void {
    this.state.saveError.set(null);
    const doc = this.state.doc();
    if (doc) this.apply(doc);
    else this.startNew();
  }

  protected async afterLifecycle(): Promise<void> {
    this.lookups.invalidate('treasury');
    await this.state.load();
    await this.chatter()?.reload();
  }

  protected leave(): void {
    this.leaving = true;
    void this.router.navigateByUrl(CONFIG.url);
  }

  protected async receive(): Promise<void> {
    const d = this.state.doc();
    if (!d || this.busy()) return;
    if (this.receiveForm.invalid) {
      this.receiveForm.markAllAsTouched();
      return;
    }
    const v = this.receiveForm.getRawValue();
    this.busy.set(true);
    this.receiveError.set(null);
    try {
      const updated = await this.api.receiveTransfer(d.id, v.date, v.notes.trim() || null);
      this.state.doc.set(updated);
      this.apply(updated);
      this.receiving.set(false);
      this.lookups.invalidate('treasury');
      this.notify.success('treasury.transfer.received', { number: displayNumber(updated) });
      await this.chatter()?.reload();
    } catch (failure) {
      this.receiveError.set(this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }
}
