import { Clipboard } from '@angular/cdk/clipboard';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { PosApi } from '../../../core/api/api-pos';
import type { EReceiptDto, EReceiptState } from '../../../core/api/api-pos.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, DatePipe, NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import type { DateRange } from '../../../shared/ui/calendar';
import { Badge } from '../../../shared/ui/chips';
import { MkDateRangePicker } from '../../../shared/ui/date-picker';
import { MkDialog } from '../../../shared/ui/dialog';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { MkSelect } from '../../../shared/ui/select';
import { Skeleton } from '../../../shared/ui/skeleton';
import { MK_TABS } from '../../../shared/ui/tabs';
import { PosNames } from '../shared/pos-names';
import { PosDeadline, PosEReceiptState } from '../shared/pos-parts';
import { eReceiptDeadline } from '../shared/pos-rules';
import { EReceiptDetails, describedIssues } from './ereceipt-details';

const STATES: readonly EReceiptState[] = ['Pending', 'NeedsCorrection', 'Late', 'Submitted', 'Valid', 'Invalid', 'Rejected', 'Corrected'];

type Row = EReceiptDto & { deviceCode: string; hoursLeft: number | null; issueText: string };

/** A date range of the filter as the API's instants: from the start of the first day to the end of the last (the user's clock). Pure. */
export function rangeInstants(range: DateRange | null): { from: string | null; to: string | null } {
  const at = (date: string | null, end: boolean) => (date ? new Date(`${date}T${end ? '23:59:59.999' : '00:00:00'}`).toISOString() : null);
  return { from: at(range?.from ?? null, false), to: at(range?.to ?? null, true) };
}

/** Pretty JSON for reading (the copy and the ETA always get the text as the device hashed it). */
export function prettyJson(raw: string | null | undefined): string {
  if (!raw) return '';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

/**
 * The Egyptian e-receipts the tills issued offline (D11, ADR 0015 §14), per company, oldest first: each with its receipt, device, ETA
 * state, chain check and the hours left before its 24-hour deadline (marked at 12 h, 20 h and past 24 h); and the ones that need a
 * correction (NeedsCorrection and ETA-Invalid) with what is wrong in words and their 96-hour limit. A drawer shows one in full, with the
 * device's JSON exactly as it was hashed. P44 submits and corrects them; this screen is where a supervisor sees what is coming.
 */
@Component({
  selector: 'mk-pos-e-receipts-page',
  imports: [TranslatePipe, AmountPipe, DatePipe, NumberPipe, Page, DataGrid, GridCell, MkButton, MkIconButton, Badge, Icon, Field, MkSelect, MkDateRangePicker, MkDialog, EmptyState, Skeleton, ...MK_TABS, PosEReceiptState, PosDeadline, EReceiptDetails],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'pos.eReceipts.title' | t" [subtitle]="'pos.eReceipts.hint' | t" width="wide">
      @if (companyOptions().length > 1) {
        <mk-select mkActions class="company" inputId="er-company" [options]="companyOptions()" [value]="companyId()" (valueChange)="companyId.set($any($event))" [ariaLabel]="'report.company' | t" />
      }
      @if (!egyptian()) {
        <mk-empty-state [title]="'pos.eReceipts.notEgypt' | t" [message]="'pos.eReceipts.notEgyptHint' | t" />
      } @else {
        <mk-tabs [value]="tab()" (valueChange)="setTab($event)">
          <mk-tab-list [ariaLabel]="'pos.eReceipts.title' | t">
            <mk-tab value="all"><mk-icon name="qrcode" [size]="18" />{{ 'pos.eReceipts.all' | t }}</mk-tab>
            <mk-tab value="correction">
              <mk-icon name="file-warning" [size]="18" />{{ 'pos.eReceipts.needsCorrection' | t }}
              @if (correction().length) {
                <mk-badge tone="danger"><bdi dir="ltr" class="mk-num">{{ correction().length | mkNumber }}</bdi></mk-badge>
              }
            </mk-tab>
          </mk-tab-list>

          <mk-tab-panel value="all">
            <form class="filters mk-panel" role="search" [attr.aria-label]="'report.filters' | t" (submit)="$event.preventDefault(); loadAll()">
              <mk-field for="er-state" [label]="'common.status' | t">
                <mk-select inputId="er-state" [options]="stateOptions()" [value]="stateFilter()" (valueChange)="stateFilter.set($any($event))" />
              </mk-field>
              <mk-field for="er-device" [label]="'pos.fields.device' | t">
                <mk-select inputId="er-device" [options]="deviceOptions()" [value]="deviceId()" (valueChange)="deviceId.set($any($event))" filter />
              </mk-field>
              <mk-field for="er-period" [label]="'pos.eReceipts.issuedBetween' | t">
                <mk-date-range-picker inputId="er-period" [value]="period()" (valueChange)="period.set($event)" />
              </mk-field>
            </form>
            <div class="legend" aria-hidden="true">
              <span><i data-level="12"></i>{{ 'pos.eReceipts.legend12' | t }}</span>
              <span><i data-level="20"></i>{{ 'pos.eReceipts.legend20' | t }}</span>
              <span><i data-level="24"></i>{{ 'pos.eReceipts.legend24' | t }}</span>
            </div>
            <mk-data-grid
              gridId="pos.eReceipts"
              [rows]="rows()"
              [columns]="columns()"
              [loading]="loadingAll()"
              [error]="errorAll()"
              [pageSize]="50"
              [emptyTitle]="'pos.eReceipts.empty' | t"
              [emptyMessage]="'pos.eReceipts.emptyHint' | t"
              (retry)="loadAll()"
              (rowClick)="open($any($event).id)"
            >
              <ng-template mkCell="state" let-row><mk-pos-ereceipt-state [state]="$any(row).state" /></ng-template>
              <ng-template mkCell="hoursLeft" let-row>
                @if ($any(row).hoursLeft !== null) {
                  <mk-pos-deadline [submitBy]="$any(row).submitBy" [state]="$any(row).state" />
                } @else {
                  <span class="muted">—</span>
                }
              </ng-template>
              <ng-template mkCell="chainStatus" let-row>
                <mk-badge [tone]="$any(row).chainStatus === 'Broken' ? 'danger' : $any(row).chainStatus === 'Verified' ? 'success' : 'attention'">{{ 'pos.chainStatus.' + $any(row).chainStatus | t }}</mk-badge>
              </ng-template>
              <ng-template mkCell="arrivedLate" let-row>
                @if ($any(row).arrivedLate) {
                  <mk-badge tone="warning"><mk-icon name="alarm-clock" [size]="13" />{{ 'pos.eReceipts.arrivedLate' | t }}</mk-badge>
                } @else {
                  <span class="muted">—</span>
                }
              </ng-template>
            </mk-data-grid>
          </mk-tab-panel>

          <mk-tab-panel value="correction">
            <p class="hint">{{ 'pos.eReceipts.correctionTabHint' | t }}</p>
            @if (loadingCorrection() && !correction().length) {
              <mk-skeleton height="160px" radius="18px" />
            } @else if (errorCorrection()) {
              <div class="error" role="alert">
                <mk-icon name="exclamation-circle" [size]="18" /><span>{{ errorCorrection() }}</span>
                <button type="button" mkButton="text" size="sm" (click)="loadCorrection()">{{ 'common.retry' | t }}</button>
              </div>
            } @else if (!correction().length) {
              <mk-empty-state [title]="'pos.eReceipts.noCorrections' | t" [message]="'pos.eReceipts.noCorrectionsHint' | t" [actionLabel]="'pos.eReceipts.all' | t" (action)="setTab('all')" />
            } @else {
              <ul class="corrections">
                @for (e of correction(); track e.id) {
                  <li class="correction">
                    <div class="c-head">
                      <button type="button" class="c-open" (click)="open(e.id)">
                        <bdi dir="ltr" class="c-number">{{ e.receiptNumber }}</bdi>
                        <span class="c-meta">{{ names.deviceName(e.deviceId) || e.posSerial }} · {{ e.dateTimeIssued | mkDate: 'datetime' }}</span>
                      </button>
                      <mk-pos-ereceipt-state [state]="e.state" />
                      @if (e.totalAmount !== null) {
                        <bdi dir="ltr" class="mk-num c-total">{{ e.totalAmount | mkAmount: currency() }}</bdi>
                      }
                    </div>
                    <ul class="c-issues">
                      @for (i of issuesOf(e); track i.code) {
                        <li [class.note]="i.note"><mk-icon [name]="i.note ? 'info-circle' : 'exclamation-circle'" [size]="16" /><span>{{ i.text }}</span></li>
                      } @empty {
                        @if (e.statusMessage) {
                          <li><mk-icon name="exclamation-circle" [size]="16" /><span>{{ e.statusMessage }}</span></li>
                        }
                      }
                    </ul>
                    <p class="c-due"><mk-icon name="clock" [size]="14" />{{ 'pos.eReceipts.correctBy' | t: { at: (e.correctBy | mkDate: 'datetime') } }}</p>
                  </li>
                }
              </ul>
            }
          </mk-tab-panel>
        </mk-tabs>
      }
    </mk-page>

    <mk-dialog [(visible)]="drawer" kind="drawer" width="min(720px, 100vw)" [header]="selected()?.receiptNumber ?? ('pos.eReceipts.one' | t)" (closed)="closeDrawer()">
      @if (selected(); as e) {
        <div class="drawer">
          <mk-pos-ereceipt-details [eReceipt]="e" [currency]="currency()" linkReceipt />
          <section class="raw" aria-labelledby="er-raw">
            <div class="raw-head">
              <h3 id="er-raw"><mk-icon name="braces" [size]="16" />{{ 'pos.eReceipts.rawJson' | t }}</h3>
              @if (e.rawJson) {
                <button type="button" mkButton="text" size="sm" [attr.aria-pressed]="pretty()" (click)="pretty.set(!pretty())">{{ (pretty() ? 'pos.eReceipts.asHashed' : 'pos.eReceipts.formatted') | t }}</button>
                <button type="button" mkIconButton [label]="'pos.eReceipts.copyJson' | t" (click)="copy(e.rawJson)"><mk-icon name="copy" [size]="16" /></button>
              }
            </div>
            @if (e.rawJson) {
              <p class="hint">{{ 'pos.eReceipts.rawHint' | t }}</p>
              <pre class="json" dir="ltr" tabindex="0" [attr.aria-label]="'pos.eReceipts.rawJson' | t">{{ pretty() ? prettyJson(e.rawJson) : e.rawJson }}</pre>
            } @else {
              <p class="hint">{{ 'pos.eReceipts.noJson' | t }}</p>
            }
          </section>
        </div>
      } @else if (drawerError()) {
        <div class="error" role="alert"><mk-icon name="exclamation-circle" [size]="18" /><span>{{ drawerError() }}</span></div>
      } @else {
        <mk-skeleton height="320px" radius="18px" />
      }
    </mk-dialog>
  `,
  styles: `
    :host { display: block; }
    .company { min-inline-size: 200px; }
    .filters { display: flex; flex-wrap: wrap; align-items: end; gap: 12px 16px; padding: 12px 16px; margin-block-end: 12px; }
    .filters > * { flex: 1 1 200px; max-inline-size: 320px; }
    .legend { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-block-end: 10px; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .legend span { display: inline-flex; align-items: center; gap: 6px; }
    .legend i { inline-size: 10px; block-size: 10px; border-radius: 50%; }
    .legend i[data-level='12'] { background: var(--mk-attention); }
    .legend i[data-level='20'] { background: var(--mk-tertiary-container); border: 1px solid var(--mk-tertiary); }
    .legend i[data-level='24'] { background: var(--mk-danger); }
    .muted { color: var(--mk-on-surface-variant); }
    .hint { margin: 0 0 12px; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .error { display: flex; align-items: center; gap: 8px; padding: 12px 14px; border-radius: var(--mk-field-radius); background: var(--mk-danger); color: var(--mk-on-danger); }
    .error span { flex: 1; }
    .corrections { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
    .correction { display: grid; gap: 8px; padding: 14px 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); border-inline-start: 4px solid var(--mk-error); }
    :host-context([data-density='desktop']) .correction { background: var(--mk-desktop-card); border-block: 1px solid var(--mk-outline-variant); border-inline-end: 1px solid var(--mk-outline-variant); }
    .c-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
    .c-open { all: unset; display: grid; gap: 2px; flex: 1 1 220px; cursor: pointer; border-radius: 6px; }
    .c-open:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .c-open:hover .c-number { text-decoration: underline; }
    .c-number { font: var(--mk-title-s); color: var(--mk-primary); }
    .c-meta { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .c-total { font: var(--mk-title-s); }
    .c-issues { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; font: var(--mk-body-m); }
    .c-issues li { display: flex; align-items: flex-start; gap: 6px; }
    .c-issues li mk-icon { flex: none; margin-block-start: 2px; color: var(--mk-error); }
    .c-issues li.note mk-icon { color: var(--mk-on-surface-variant); }
    .c-due { display: flex; align-items: center; gap: 6px; margin: 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .drawer { display: grid; gap: 18px; }
    .raw { display: grid; gap: 8px; }
    .raw-head { display: flex; align-items: center; gap: 6px; }
    .raw-head h3 { display: flex; align-items: center; gap: 6px; flex: 1; margin: 0; font: var(--mk-title-s); }
    .raw .hint { margin: 0; font: var(--mk-body-s); }
    .json { margin: 0; padding: 12px; max-block-size: 48dvh; overflow: auto; border-radius: var(--mk-field-radius); background: var(--mk-surface-container-high); color: var(--mk-on-surface); font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace; font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-all; text-align: left; }
    .json:focus-visible { outline: 2px solid var(--mk-primary); }
  `,
})
export class EReceiptsPage {
  private readonly api = inject(PosApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly branches = inject(BranchContext);
  private readonly router = inject(Router);
  private readonly clipboard = inject(Clipboard);
  protected readonly names = inject(PosNames);

  /** Route data (`/pos/e-receipts/needs-correction`) and query parameters (`?state=Late`, `?id=` opens one). */
  // The router sets an input it has no value for to undefined: /pos/e-receipts has no `tab` in its data.
  readonly tab = input<string, string | null | undefined>('all', { transform: (v) => v || 'all' });
  readonly state = input<string | null>(null);
  readonly id = input<string | null>(null);

  protected readonly companyId = signal<string | null>(null);
  protected readonly stateFilter = signal<EReceiptState | null>(null);
  protected readonly deviceId = signal<string | null>(null);
  protected readonly period = signal<DateRange | null>(null);
  protected readonly all = signal<EReceiptDto[]>([]);
  protected readonly loadingAll = signal(true);
  protected readonly errorAll = signal<string | null>(null);
  protected readonly correction = signal<EReceiptDto[]>([]);
  protected readonly loadingCorrection = signal(true);
  protected readonly errorCorrection = signal<string | null>(null);
  protected readonly drawer = signal(false);
  protected readonly selected = signal<EReceiptDto | null>(null);
  protected readonly drawerError = signal<string | null>(null);
  protected readonly pretty = signal(false);
  private readonly now = signal(Date.now());
  private sequence = 0;

  protected readonly prettyJson = prettyJson;
  protected readonly company = computed(() => this.branches.companies().find((c) => c.id === this.companyId()) ?? this.branches.company());
  protected readonly egyptian = computed(() => (this.company()?.country ?? 'EG') === 'EG');
  protected readonly currency = computed(() => this.company()?.baseCurrency ?? 'EGP');
  protected readonly companyOptions = computed(() => this.branches.companies().map((c) => ({ value: c.id, label: this.i18n.name(c), hint: c.code })));
  protected readonly stateOptions = computed(() => [{ value: null as EReceiptState | null, label: this.i18n.t('pos.eReceipts.anyState') }, ...STATES.map((s) => ({ value: s as EReceiptState | null, label: this.i18n.t(`pos.eReceiptState.${s}`) }))]);
  protected readonly deviceOptions = computed(() => [
    { value: null as string | null, label: this.i18n.t('pos.eReceipts.anyDevice') },
    ...this.names
      .terminals()
      .filter((t) => !this.companyId() || t.companyId === this.companyId())
      .flatMap((t) => t.devices.map((d) => ({ value: d.id as string | null, label: `${d.code} · ${d.name}`, hint: d.etaSerial }))),
  ]);

  protected readonly rows = computed<Row[]>(() =>
    this.all().map((e) => ({
      ...e,
      deviceCode: this.names.device(e.deviceId)?.code ?? e.posSerial,
      hoursLeft: eReceiptDeadline(e, this.now())?.hoursLeft ?? null,
      issueText: describedIssues(e.issues, this.i18n)[0]?.text ?? '',
    })),
  );
  protected readonly columns = computed<GridColumn<Row>[]>(() => [
    { field: 'dateTimeIssued', headerKey: 'pos.eReceipts.issuedAt', type: 'datetime', sortable: true, mobile: 'meta', width: '170px' },
    { field: 'receiptNumber', headerKey: 'pos.eReceipts.receiptNumber', ltr: true, sortable: true, filter: 'text', mobile: 'title', width: '170px' },
    { field: 'kind', headerKey: 'pos.eReceipts.kind', value: (r) => this.i18n.t(`pos.receiptKind.${r.kind}`), groupable: true, sortable: true, width: '110px' },
    { field: 'deviceCode', headerKey: 'pos.fields.device', ltr: true, groupable: true, sortable: true, filter: 'text', width: '130px' },
    { field: 'state', headerKey: 'common.status', type: 'custom', value: (r) => this.i18n.t(`pos.eReceiptState.${r.state}`), groupable: true, sortable: true, mobile: 'status', width: '150px' },
    { field: 'hoursLeft', headerKey: 'pos.eReceipts.hoursLeft', type: 'custom', value: (r) => r.hoursLeft ?? Number.POSITIVE_INFINITY, sortable: true, width: '150px' },
    { field: 'submitBy', headerKey: 'pos.eReceipts.submitBy', type: 'datetime', sortable: true, width: '170px' },
    { field: 'arrivedLate', headerKey: 'pos.eReceipts.late', type: 'custom', value: (r) => (r.arrivedLate ? 1 : 0), sortable: true, width: '130px' },
    { field: 'chainStatus', headerKey: 'pos.eReceipts.chain', type: 'custom', value: (r) => r.chainStatus, groupable: true, sortable: true, width: '130px' },
    { field: 'issueText', headerKey: 'pos.eReceipts.issuesTitle', sortable: true, filter: 'text', mobile: 'subtitle' },
    { field: 'totalAmount', headerKey: 'pos.eReceipts.totalAmount', type: 'money', currency: this.currency(), sortable: true, width: '130px' },
    { field: 'posSerial', headerKey: 'pos.eReceipts.posSerial', ltr: true, hidden: true, width: '210px' },
    { field: 'uuid', headerKey: 'pos.eReceipts.uuid', ltr: true, hidden: true, width: '260px' },
  ]);

  constructor() {
    void this.names.loadTerminals();
    effect(() => {
      const company = this.branches.company()?.id ?? null;
      untracked(() => {
        if (!this.companyId()) this.companyId.set(company);
      });
    });
    effect(() => {
      const s = this.state();
      untracked(() => this.stateFilter.set(STATES.includes(s as EReceiptState) ? (s as EReceiptState) : null));
    });
    effect(() => {
      this.companyId();
      this.stateFilter();
      this.deviceId();
      this.period();
      untracked(() => void this.loadAll());
    });
    effect(() => {
      this.companyId();
      untracked(() => void this.loadCorrection());
    });
    effect(() => {
      const id = this.id();
      untracked(() => {
        if (id) void this.open(id, false);
      });
    });
  }

  protected setTab(tab: string): void {
    void this.router.navigateByUrl(tab === 'correction' ? '/pos/e-receipts/needs-correction' : '/pos/e-receipts');
  }

  protected issuesOf(e: EReceiptDto) {
    return describedIssues(e.issues, this.i18n);
  }

  protected async loadAll(): Promise<void> {
    const companyId = this.companyId();
    if (!companyId || !this.egyptian()) {
      this.loadingAll.set(false);
      return;
    }
    const run = ++this.sequence;
    this.loadingAll.set(true);
    this.errorAll.set(null);
    try {
      const list = await this.api.eReceipts({ companyId, state: this.stateFilter(), deviceId: this.deviceId(), ...rangeInstants(this.period()), take: 500 });
      if (run !== this.sequence) return;
      this.now.set(Date.now());
      this.all.set(list);
    } catch (failure) {
      if (run === this.sequence) this.errorAll.set(this.errors.describe(failure));
    } finally {
      if (run === this.sequence) this.loadingAll.set(false);
    }
  }

  protected async loadCorrection(): Promise<void> {
    const companyId = this.companyId();
    if (!companyId || !this.egyptian()) {
      this.loadingCorrection.set(false);
      return;
    }
    this.loadingCorrection.set(true);
    this.errorCorrection.set(null);
    try {
      this.correction.set(await this.api.eReceiptsNeedingCorrection(companyId));
    } catch (failure) {
      this.errorCorrection.set(this.errors.describe(failure));
    } finally {
      this.loadingCorrection.set(false);
    }
  }

  protected async open(id: string, remember = true): Promise<void> {
    this.selected.set(null);
    this.drawerError.set(null);
    this.pretty.set(false);
    this.drawer.set(true);
    if (remember) void this.router.navigate([], { queryParams: { id }, queryParamsHandling: 'merge', replaceUrl: true });
    try {
      this.selected.set(await this.api.eReceipt(id));
    } catch (failure) {
      this.drawerError.set(this.errors.describe(failure));
    }
  }

  protected closeDrawer(): void {
    if (this.id()) void this.router.navigate([], { queryParams: { id: null }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected copy(text: string | null): void {
    if (text && this.clipboard.copy(text)) this.notify.success('common.copied');
    else this.notify.info('common.copyFailed');
  }
}
