import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { TaxApi } from '../../../core/api/api-tax';
import type { EReceiptDto, EReceiptState } from '../../../core/api/api-tax.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { listSource } from '../../../shared/data-grid/list-source';
import { Badge, BadgeTone } from '../../../shared/ui/chips';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Page } from '../../../shared/ui/page';
import { MkSelect } from '../../../shared/ui/select';
import type { SelectOption } from '../../../shared/ui/options';
import { MK_TABS } from '../../../shared/ui/tabs';
import { CompanyScope, CompanySelect } from '../../accounting/common/company-scope';
import { EntrySources } from '../../accounting/common/entry-sources';
import { exportRows } from '../../accounting/common/grid-file';

interface InvoiceRow {
  id: string;
  typeKey: string;
  number: string | null;
  draftReference: string;
  eInvoiceStatus: string | null;
}

/** E-invoice states → meaning colours (the label always comes with the colour). */
export const EINVOICE_TONES: Record<string, BadgeTone> = { NotRequired: 'neutral', Pending: 'warning', Submitted: 'info', Accepted: 'success', Rejected: 'danger', Cancelled: 'neutral' };
export const ERECEIPT_TONES: Record<EReceiptState, BadgeTone> = { Pending: 'warning', NeedsCorrection: 'danger', Late: 'danger', Submitted: 'info', Valid: 'success', Invalid: 'danger', Rejected: 'danger', Corrected: 'neutral' };

/**
 * Where e-invoices and e-receipts stand (P8, SPEC §10.4): sales invoices with their e-invoice state, and in
 * Egypt the tills' e-receipts — pending, late, to correct — against their 24-hour deadline. Nothing is sent
 * from Makhazin before the authorities' integrations (P44, P45); each tab needs its module's permission.
 */
@Component({
  selector: 'mk-einvoice-status-page',
  imports: [TranslatePipe, CompanySelect, DataGrid, GridCell, Badge, EmptyState, MkSelect, MK_TABS, Page],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'tax.einvoice.title' | t" [subtitle]="'tax.einvoice.hint' | t" width="wide">
      <mk-company-select mkActions />
      @if (canInvoices() || canReceipts()) {
        <mk-tabs [(value)]="tab">
          <mk-tab-list [ariaLabel]="'tax.einvoice.title' | t">
            @if (canInvoices()) {
              <mk-tab value="invoices">{{ 'tax.einvoice.invoices' | t }}</mk-tab>
            }
            @if (canReceipts()) {
              <mk-tab value="receipts">{{ 'tax.einvoice.receipts' | t }}</mk-tab>
            }
          </mk-tab-list>
          @if (canInvoices()) {
            <mk-tab-panel value="invoices">
              <p class="hint">{{ 'tax.einvoice.invoicesHint' | t }}</p>
              <mk-data-grid gridId="tax.einvoices" [source]="invoices" [emptyTitle]="'tax.einvoice.noInvoices' | t" (rowClick)="openInvoice($event)">
                <ng-template mkCell="eInvoiceStatus" let-row>
                  @if ($any(row).eInvoiceStatus; as s) {
                    <mk-badge [tone]="tones[s] ?? 'neutral'">{{ 'tax.einvoice.status.' + s | t }}</mk-badge>
                  }
                </ng-template>
              </mk-data-grid>
            </mk-tab-panel>
          }
          @if (canReceipts()) {
            <mk-tab-panel value="receipts">
              <div class="bar">
                <p class="hint">{{ 'tax.einvoice.receiptsHint' | t }}</p>
                <mk-select class="state" [options]="stateOptions()" [value]="state()" (valueChange)="state.set($any($event))" [ariaLabel]="'tax.einvoice.state' | t" />
              </div>
              <mk-data-grid
                gridId="tax.ereceipts"
                [rows]="receipts()"
                [columns]="receiptColumns()"
                [loading]="loading()"
                [error]="error()"
                [clickable]="false"
                [exporter]="exporter"
                [emptyTitle]="'tax.einvoice.noReceipts' | t"
                (retry)="loadReceipts()"
              >
                <ng-template mkCell="state" let-row><mk-badge [tone]="receiptTone($any(row).state)">{{ 'tax.einvoice.receiptState.' + $any(row).state | t }}</mk-badge></ng-template>
                <ng-template mkCell="chainStatus" let-row>{{ 'tax.einvoice.chain.' + $any(row).chainStatus | t }}</ng-template>
              </mk-data-grid>
            </mk-tab-panel>
          }
        </mk-tabs>
      } @else {
        <mk-empty-state [title]="'tax.einvoice.noAccessTitle' | t" [message]="'tax.einvoice.noAccessText' | t" />
      }
    </mk-page>
  `,
  styles: `
    mk-tab-panel { padding-block-start: 12px; }
    .hint { margin: 0 0 12px; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .bar { display: flex; flex-wrap: wrap; align-items: start; justify-content: space-between; gap: 8px 16px; }
    .state { inline-size: 220px; }
  `,
})
export class EInvoiceStatusPage {
  private readonly api = inject(TaxApi);
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);
  private readonly sources = inject(EntrySources);
  private readonly scope = inject(CompanyScope);

  protected readonly tones = EINVOICE_TONES;
  protected receiptTone(state: string): BadgeTone {
    return ERECEIPT_TONES[state as EReceiptState] ?? 'neutral';
  }
  protected readonly canInvoices = computed(() => this.session.can('sa.invoices.view', 'sales'));
  protected readonly canReceipts = computed(() => this.session.can('pos.sales.view', 'pos') && this.scope.country() === 'EG');
  protected readonly tab = signal(this.canInvoices() ? 'invoices' : 'receipts');

  protected readonly invoices = listSource<InvoiceRow>('sa.invoices', {
    columns: {
      number: { value: (r) => r.number ?? r.draftReference, ltr: true, mobile: 'title' },
      eInvoiceStatus: { type: 'custom', mobile: 'status' },
    },
  });

  protected readonly state = signal<EReceiptState | null>(null);
  protected readonly receipts = signal<EReceiptDto[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly stateOptions = computed<SelectOption<EReceiptState | null>[]>(() => [
    { value: null, label: this.i18n.t('tax.einvoice.allStates') },
    ...(['Pending', 'NeedsCorrection', 'Late', 'Submitted', 'Valid', 'Invalid', 'Rejected', 'Corrected'] as const).map((s) => ({ value: s, label: this.i18n.t(`tax.einvoice.receiptState.${s}`) })),
  ]);
  protected readonly receiptColumns = computed<GridColumn<EReceiptDto>[]>(() => [
    { field: 'receiptNumber', headerKey: 'tax.einvoice.receipt', ltr: true, mobile: 'title' },
    { field: 'dateTimeIssued', headerKey: 'tax.einvoice.issued', type: 'datetime', mobile: 'meta' },
    { field: 'submitBy', headerKey: 'tax.einvoice.submitBy', type: 'datetime' },
    { field: 'totalAmount', headerKey: 'tax.einvoice.total', type: 'money', currency: this.scope.baseCurrency(), mobile: 'meta' },
    { field: 'state', headerKey: 'tax.einvoice.state', type: 'custom', groupable: true, value: (r) => this.i18n.t(`tax.einvoice.receiptState.${r.state}`), mobile: 'status' },
    { field: 'chainStatus', headerKey: 'tax.einvoice.chainStatus', type: 'custom', groupable: true, value: (r) => this.i18n.t(`tax.einvoice.chain.${r.chainStatus}`) },
    { field: 'posSerial', headerKey: 'tax.einvoice.device', ltr: true, groupable: true, hidden: true },
    { field: 'uuid', headerKey: 'tax.einvoice.uuid', ltr: true, hidden: true },
    { field: 'issues', headerKey: 'tax.einvoice.issues', value: (r) => r.issues.join(' · '), hidden: true },
  ]);
  protected readonly exporter = exportRows<EReceiptDto>('e-receipts', 'tax.einvoice.receipts');

  constructor() {
    if (this.canInvoices()) void this.invoices.load();
    effect(() => {
      this.state();
      this.scope.companyId();
      untracked(() => {
        if (this.canReceipts()) void this.loadReceipts();
      });
    });
  }

  protected async loadReceipts(): Promise<void> {
    const companyId = this.scope.companyId();
    if (!companyId) return;
    this.loading.set(true);
    this.error.set(null);
    try {
      this.receipts.set(await this.api.eReceipts(companyId, this.state()));
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected openInvoice(row: InvoiceRow): void {
    const route = this.sources.route(row.typeKey, row.id);
    if (route) void this.router.navigateByUrl(route);
  }
}
