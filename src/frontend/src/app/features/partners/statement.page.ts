import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { PartnersApi, StatementParams } from '../../core/api/api-partners';
import type { PartnerRole, PartnerStatementDto, PartnerStatementLineDto } from '../../core/api/api-partners.types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { DigitsPipe, MoneyPipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { CanDirective } from '../../core/session/can.directive';
import { perm } from '../../core/session/permission-keys';
import { SessionService } from '../../core/session/session.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { ExportRequest, GridColumn } from '../../shared/data-grid/data-grid.types';
import { saveBlob } from '../../shared/data-grid/saved-filters';
import { CurrencyPicker, PartnerPicker } from '../../shared/pickers';
import { printBlob } from '../../shared/report/report-page';
import { MkButton } from '../../shared/ui/button';
import { DateRange, todayIso } from '../../shared/ui/calendar';
import { MkDateRangePicker } from '../../shared/ui/date-picker';
import { EmptyState } from '../../shared/ui/empty-state';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { Page } from '../../shared/ui/page';
import { MkRadioGroup } from '../../shared/ui/radio';
import { EntryDrawer } from './entry-drawer';
import { PARTNERS, PARTNERS_MODULE } from './partners.access';
import { SettlementDrawer } from './settlement-drawer';
import { StatementEmailDialog } from './statement-email-dialog';

interface Line extends PartnerStatementLineDto {
  id: string;
}

/**
 * A partner's statement of account: the opening balance, every document of the period with the running balance, and the
 * closing balance — in the base currency (with the realized exchange differences) or in one of the partner's
 * currencies. Excel, PDF, print with the tenant's template, and email as a PDF. Opened from a partner, or from the
 * reports with a partner to choose.
 */
@Component({
  selector: 'mk-statement-page',
  imports: [
    TranslatePipe,
    DigitsPipe,
    MoneyPipe,
    CanDirective,
    Page,
    Field,
    DataGrid,
    GridCell,
    PartnerPicker,
    CurrencyPicker,
    MkDateRangePicker,
    MkRadioGroup,
    MkButton,
    Icon,
    EmptyState,
    StatementEmailDialog,
    EntryDrawer,
    SettlementDrawer,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'partners.statement.title' | t" [subtitle]="subtitle()" width="wide">
      @if (partnerId()) {
        <ng-container ngProjectAs="[mkActions]">
          <button *mkCan="perm(PARTNERS.reports, 'print'); module: MODULE" type="button" mkButton="outlined" (click)="emailing.set(true)"><mk-icon name="envelope" />{{ 'partners.statement.email' | t }}</button>
          <button *mkCan="perm(PARTNERS.reports, 'print'); module: MODULE" type="button" mkButton="filled" [loading]="printing()" (click)="print()"><mk-icon name="print" />{{ 'report.print' | t }}</button>
        </ng-container>
      }
      <form class="filters mk-panel" role="search" [attr.aria-label]="'report.filters' | t" (submit)="$event.preventDefault(); load()">
        @if (!id()) {
          <mk-field for="st-partner" [label]="'partners.ledger.partner' | t">
            <mk-partner-picker inputId="st-partner" [value]="partnerId()" (valueChange)="set({ partner: $event })" />
          </mk-field>
        }
        <mk-field for="st-role" [label]="'partners.page.ledger' | t">
          <mk-radio-group inputId="st-role" appearance="segmented" [options]="roleOptions()" [value]="roleValue()" (valueChange)="set({ role: $any($event) })" />
        </mk-field>
        <mk-field for="st-period" [label]="'report.period' | t">
          <mk-date-range-picker inputId="st-period" [value]="period()" (valueChange)="setPeriod($event)" />
        </mk-field>
        @if (companyOptions().length > 1) {
          <mk-field for="st-company" [label]="'report.company' | t">
            <mk-radio-group inputId="st-company" appearance="segmented" [options]="companyOptions()" [value]="companyId()" (valueChange)="company.set($any($event))" />
          </mk-field>
        }
        <mk-field for="st-currency" [label]="'partners.ledger.currency' | t" [hint]="'partners.statement.currencyHint' | t">
          <mk-currency-picker inputId="st-currency" [value]="currency()" (valueChange)="currencyChoice.set($event)" />
        </mk-field>
      </form>

      @if (!partnerId()) {
        <mk-empty-state [title]="'partners.statement.choose' | t" [message]="'partners.statement.chooseHint' | t" />
      } @else {
        @if (statement(); as s) {
          <dl class="summary" aria-live="polite">
            <div><dt>{{ 'partners.statement.opening' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ s.openingBalance | mkMoney: s.currency }}</bdi></dd></div>
            <div><dt>{{ 'partners.statement.debit' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ s.totalDebit | mkMoney: s.currency }}</bdi></dd></div>
            <div><dt>{{ 'partners.statement.credit' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ s.totalCredit | mkMoney: s.currency }}</bdi></dd></div>
            <div class="closing"><dt>{{ 'partners.statement.closing' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ s.closingBalance | mkMoney: s.currency }}</bdi></dd></div>
          </dl>
          <p class="help">{{ 'partners.statement.help.' + s.role | t }}</p>
        }
        <mk-data-grid
          gridId="partners.statement"
          [rows]="lines()"
          [columns]="columns()"
          [loading]="loading()"
          [error]="error()"
          [pageSize]="100"
          [exporter]="canExport() ? exporter : null"
          [emptyTitle]="'partners.statement.empty' | t"
          [emptyMessage]="'partners.statement.emptyHint' | t"
          stickyFirstColumn
          (retry)="load()"
          (rowClick)="open($event)"
        >
          <ng-template mkCell="sourceNumber" let-row>
            <bdi dir="ltr" [class.link]="opens($any(row))">{{ $any(row).sourceNumber ?? '—' | mkDigits }}</bdi>
          </ng-template>
        </mk-data-grid>
      }
    </mk-page>
    @if (statement(); as s) {
      <mk-statement-email-dialog [(visible)]="emailing" [statement]="s" />
    }
    <mk-entry-drawer [(visible)]="entryOpen" [entryId]="entry()" (changed)="load()" />
    <mk-settlement-drawer [(visible)]="settlementOpen" [settlementId]="settlement()" (changed)="load()" />
  `,
  styles: `
    .filters { display: flex; flex-wrap: wrap; align-items: start; gap: 12px 16px; padding: 12px 16px; margin-block-end: 16px; border-radius: var(--mk-panel-radius, var(--mk-card-radius)); }
    .filters > * { flex: 1 1 200px; max-inline-size: 320px; }
    .summary { display: grid; gap: 12px; margin: 0 0 12px; grid-template-columns: repeat(auto-fit, minmax(min(160px, 100%), 1fr)); }
    .summary > div { padding: 12px 16px; border-radius: var(--mk-card-radius); background: var(--mk-surface-container); }
    .summary .closing { background: var(--mk-secondary-container); color: var(--mk-on-secondary-container); }
    dt { font: var(--mk-body-s); opacity: 0.85; }
    dd { margin: 4px 0 0; font: var(--mk-title-m); }
    .help { margin: 0 0 12px; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .link { color: var(--mk-primary); }
  `,
})
export class StatementPage {
  private readonly api = inject(PartnersApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly router = inject(Router);
  protected readonly PARTNERS = PARTNERS;
  protected readonly MODULE = PARTNERS_MODULE;
  protected readonly perm = perm;

  /** Route parameter (a partner's own statement), or the `partner` query parameter (the report). */
  readonly id = input<string | null>(null);
  readonly partner = input<string | null>(null);
  readonly role = input<string | null>(null);

  protected readonly partnerId = computed(() => this.id() ?? this.partner());
  protected readonly roleValue = computed<PartnerRole>(() => (this.role() === 'Vendor' ? 'Vendor' : 'Customer'));
  protected readonly roleOptions = computed(() => (['Customer', 'Vendor'] as const).map((value) => ({ value, label: this.i18n.t(`partners.ledgers.${value}`) })));
  protected readonly company = signal<string | null>(null);
  protected readonly companyId = computed(() => this.company() ?? this.branches.company()?.id ?? null);
  protected readonly companyOptions = computed(() => this.branches.companies().map((c) => ({ value: c.id, label: this.i18n.name(c) })));
  private readonly base = computed(() => this.branches.companies().find((c) => c.id === this.companyId())?.baseCurrency ?? null);
  protected readonly currencyChoice = signal<string | null>(null);
  protected readonly currency = computed(() => this.currencyChoice() ?? this.base());
  protected readonly period = signal<DateRange>({ from: `${todayIso().slice(0, 4)}-01-01`, to: todayIso() });

  protected readonly statement = signal<PartnerStatementDto | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly printing = signal(false);
  protected readonly emailing = signal(false);
  private sequence = 0;

  protected readonly canLedger = computed(() => this.session.can(perm(PARTNERS.ledger, 'view'), PARTNERS_MODULE));
  protected readonly canSettlements = computed(() => this.session.can(perm(PARTNERS.settlements, 'view'), PARTNERS_MODULE));
  protected readonly entryOpen = signal(false);
  protected readonly entry = signal<string | null>(null);
  protected readonly settlementOpen = signal(false);
  protected readonly settlement = signal<string | null>(null);
  protected readonly canExport = computed(() => this.session.can(perm(PARTNERS.reports, 'export'), PARTNERS_MODULE));
  protected readonly lines = computed<Line[]>(() => (this.statement()?.lines ?? []).map((l, i) => ({ ...l, id: String(i) })));
  protected readonly subtitle = computed(() => {
    const s = this.statement();
    return s && this.partnerId() ? `${s.partnerCode} · ${this.i18n.locale() === 'ar' ? s.partnerNameAr : s.partnerNameEn}` : null;
  });
  protected readonly columns = computed<GridColumn<Line>[]>(() => {
    const currency = this.statement()?.currency;
    return [
      { field: 'date', headerKey: 'partners.ledger.date', type: 'date', width: '120px', mobile: 'meta', sortable: false },
      { field: 'kind', headerKey: 'partners.ledger.kind', value: (l) => this.kind(l.kind), mobile: 'subtitle', sortable: false, groupable: true },
      { field: 'sourceNumber', headerKey: 'partners.ledger.document', type: 'custom', mobile: 'title', sortable: false },
      { field: 'description', headerKey: 'partners.ledger.description', value: (l) => l.description ?? '', sortable: false },
      { field: 'dueDate', headerKey: 'partners.ledger.dueDate', type: 'date', width: '120px', sortable: false },
      { field: 'debit', headerKey: 'partners.ledger.debit', type: 'money', currency, sortable: false, value: (l) => l.debit || null },
      { field: 'credit', headerKey: 'partners.ledger.credit', type: 'money', currency, sortable: false, value: (l) => l.credit || null },
      { field: 'balance', headerKey: 'partners.statement.balance', type: 'money', currency, sortable: false, mobile: 'meta' },
    ];
  });

  private readonly params = computed<StatementParams | null>(() => {
    const companyId = this.companyId();
    if (!companyId) return null;
    return { companyId, role: this.roleValue(), from: this.period().from, to: this.period().to, currency: this.currency() };
  });

  constructor() {
    effect(() => {
      const id = this.partnerId();
      const params = this.params();
      untracked(() => {
        if (id && params) void this.load();
        else this.statement.set(null);
      });
    });
  }

  private kind(kind: string): string {
    const key = `partners.kinds.${kind}`;
    return this.i18n.has(key) ? this.i18n.t(key) : kind;
  }

  protected set(params: Record<string, string | null>): void {
    void this.router.navigate([], { queryParams: params, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected setPeriod(range: DateRange | null): void {
    this.period.set(range?.from || range?.to ? range! : { from: `${todayIso().slice(0, 4)}-01-01`, to: todayIso() });
  }

  protected async load(): Promise<void> {
    const id = this.partnerId();
    const params = this.params();
    if (!id || !params) return;
    const sequence = ++this.sequence;
    this.loading.set(true);
    this.error.set(null);
    try {
      const statement = await this.api.statement(id, params);
      if (sequence === this.sequence) this.statement.set(statement);
    } catch (failure) {
      if (sequence === this.sequence) this.error.set(this.errors.describe(failure));
    } finally {
      if (sequence === this.sequence) this.loading.set(false);
    }
  }

  /** A line opens its item (which names the document), or the match that made an exchange difference. */
  protected opens(line: PartnerStatementLineDto): boolean {
    return line.entryId ? this.canLedger() : !!line.settlementId && this.canSettlements();
  }

  protected open(line: Line): void {
    if (!this.opens(line)) return;
    if (line.entryId) {
      this.entry.set(line.entryId);
      this.entryOpen.set(true);
    } else {
      this.settlement.set(line.settlementId);
      this.settlementOpen.set(true);
    }
  }

  protected readonly exporter = (request: ExportRequest<Line>) => void this.download(request.format);

  private async download(format: 'xlsx' | 'pdf'): Promise<void> {
    const id = this.partnerId();
    const params = this.params();
    if (!id || !params) return;
    try {
      const file = await this.api.statementFile(id, params, format, this.i18n.locale());
      saveBlob(file.blob, file.fileName ?? `statement.${format}`);
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  protected async print(): Promise<void> {
    const id = this.partnerId();
    const params = this.params();
    if (!id || !params) return;
    this.printing.set(true);
    try {
      printBlob((await this.api.statementPdf(id, params)).blob);
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.printing.set(false);
    }
  }
}
