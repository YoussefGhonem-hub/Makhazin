import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PosApi } from '../../../core/api/api-pos';
import type { PosReceiptDto, ReceiptPaymentDto } from '../../../core/api/api-pos.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, DatePipe, NumberPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { PageService } from '../../../core/layout/page.service';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import type { TaxTotal } from '../../../shared/document/document-totals';
import { DocumentTotals } from '../../../shared/document/document-totals';
import { Lookups } from '../../../shared/lookups/lookups';
import { printBlob } from '../../../shared/report/report-page';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import { EReceiptDetails } from '../e-receipts/ereceipt-details';
import { POS_MODULE } from '../pos.access';
import { PosNames } from '../shared/pos-names';
import { PosEInvoiceStatus, PosFlags } from '../shared/pos-parts';
import { PosJournalEntries } from '../shared/pos-journal';
import { POS_STYLES } from '../shared/pos-styles';

/**
 * A POS sale or return (P13, ADR 0015 §6): its lines as the till priced them (barcode, scale weight, a price that changed since the till's
 * snapshot, free lines, what was returned since), the tenders (tendered and applied, the change), the taxes, the sync flags, a supervisor's
 * override, the e-invoice status and — in Egypt — the e-receipt the device issued with its UUID, chain check and QR. A return links its sale
 * and its credit note. Reprint: the 80 mm PDF through the browser's print dialog.
 */
@Component({
  selector: 'mk-pos-receipt-page',
  imports: [RouterLink, TranslatePipe, AmountPipe, DatePipe, NumberPipe, QuantityPipe, CanDirective, Page, MkButton, Badge, Icon, Skeleton, StateSwitcher, StateTemplate, DocumentTotals, PosFlags, PosEInvoiceStatus, EReceiptDetails, PosJournalEntries],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()" width="wide">
      @if (receipt()) {
        <button *mkCan="'pos.sales.print'; module: module" mkActions type="button" mkButton="outlined" [loading]="printing()" (click)="reprint()"><mk-icon name="print" />{{ 'pos.receipts.reprint' | t }}</button>
      }
      <mk-state-switcher [state]="state()" [errorMessage]="error()" (retry)="load()">
        <ng-template mkState="loading"><mk-skeleton height="420px" radius="18px" /></ng-template>
        <ng-template mkState="content">
          @if (receipt(); as r) {
            @let cur = r.currencyCode;
            <div class="stack">
              <div class="chips">
                <mk-badge [tone]="r.kind === 'Return' ? 'warning' : 'neutral'"><mk-icon [name]="r.kind === 'Return' ? 'undo' : 'receipt'" [size]="13" />{{ 'pos.receiptKind.' + r.kind | t }}</mk-badge>
                <mk-pos-einvoice [status]="r.eInvoiceStatus" />
                @if (r.offline) {
                  <mk-badge tone="neutral"><mk-icon name="wifi-off" [size]="13" />{{ 'pos.receipts.offline' | t }}</mk-badge>
                }
                @if (r.journalDeferred) {
                  <mk-badge tone="info">{{ 'pos.receipts.journalDeferred' | t }}</mk-badge>
                }
                <mk-pos-flags [flags]="r.flags" [label]="'pos.receipts.flags' | t" />
              </div>

              @if (r.kind === 'Return' && r.originalReceiptId) {
                <div class="banner info" role="note">
                  <mk-icon name="undo" [size]="18" />
                  <span>{{ 'pos.receipts.returnOf' | t }} <a class="link on" [routerLink]="['/pos/receipts', r.originalReceiptId]">{{ 'pos.receipts.openOriginal' | t }}</a>
                    @if (r.creditNoteNumber) {
                      · {{ 'pos.receipts.creditNote' | t }}
                      @if (canCreditNotes && r.creditNoteId) {
                        <a class="link on" [routerLink]="['/sales/credit-notes', r.creditNoteId]"><bdi dir="ltr">{{ r.creditNoteNumber }}</bdi></a>
                      } @else {
                        <bdi dir="ltr">{{ r.creditNoteNumber }}</bdi>
                      }
                    }
                  </span>
                </div>
              }

              <div class="top">
                <section class="card" aria-labelledby="r-facts">
                  <h2 id="r-facts"><mk-icon name="receipt" [size]="18" />{{ 'pos.receipts.receipt' | t }}</h2>
                  <dl class="facts">
                    <div><dt>{{ 'pos.receipts.number' | t }}</dt><dd><bdi dir="ltr">{{ r.number }}</bdi></dd></div>
                    @if (r.deviceNumber && r.deviceNumber !== r.number) {
                      <div><dt>{{ 'pos.receipts.deviceNumber' | t }}</dt><dd><bdi dir="ltr">{{ r.deviceNumber }}</bdi></dd></div>
                    }
                    <div><dt>{{ 'pos.receipts.madeAt' | t }}</dt><dd>{{ r.madeAt | mkDate: 'datetime' }}</dd></div>
                    <div><dt>{{ 'pos.receipts.syncedAt' | t }}</dt><dd>{{ r.syncedAt | mkDate: 'datetime' }}</dd></div>
                    <div><dt>{{ 'pos.fields.shift' | t }}</dt><dd>
                      @if (canShifts) {
                        <a class="link" [routerLink]="['/pos/shifts', r.shiftId]"><bdi dir="ltr">{{ r.shiftNumber ?? '—' }}</bdi></a>
                      } @else {
                        <bdi dir="ltr">{{ r.shiftNumber ?? '—' }}</bdi>
                      }
                    </dd></div>
                    <div><dt>{{ 'pos.fields.terminal' | t }}</dt><dd>{{ names.terminalName(r.terminalId) || '—' }}</dd></div>
                    <div><dt>{{ 'pos.fields.cashier' | t }}</dt><dd>{{ names.userName(r.cashierId) || '—' }}</dd></div>
                    <div><dt>{{ 'pos.receipts.customer' | t }}</dt><dd>
                      {{ customerName() || ('pos.receipts.walkIn' | t) }}
                      @if (r.customerMobile) {
                        <span class="sub"><bdi dir="ltr">{{ r.customerMobile }}</bdi></span>
                      }
                    </dd></div>
                    @if (r.buyerName || r.buyerTaxNumber) {
                      <div><dt>{{ 'pos.receipts.buyer' | t }}</dt><dd>{{ r.buyerName || '—' }}
                        @if (r.buyerTaxNumber) {
                          <span class="sub"><bdi dir="ltr">{{ r.buyerTaxNumber }}</bdi></span>
                        }
                      </dd></div>
                    }
                    @if (r.overrideBy) {
                      <div><dt>{{ 'pos.receipts.override' | t }}</dt><dd>
                        {{ names.userName(r.overrideBy) || '—' }}
                        <mk-badge [tone]="r.overrideVerified ? 'success' : 'warning'">{{ (r.overrideVerified ? 'pos.receipts.overrideVerified' : 'pos.receipts.overrideUnverified') | t }}</mk-badge>
                        @if (r.overrideKind) {
                          <span class="sub">{{ overrideKind(r.overrideKind) }}</span>
                        }
                      </dd></div>
                    }
                    @if (r.reason) {
                      <div><dt>{{ 'pos.receipts.reason' | t }}</dt><dd>{{ r.reason }}</dd></div>
                    }
                    @if (r.voidedLines > 0) {
                      <div><dt>{{ 'pos.receipts.voided' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ r.voidedLines | mkNumber }} · {{ r.voidedAmount | mkAmount: cur }}</bdi></dd></div>
                    }
                    @if (r.deviceTotal !== null && r.deviceTotal !== r.total) {
                      <div><dt>{{ 'pos.receipts.deviceTotal' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ r.deviceTotal | mkAmount: cur }}</bdi></dd></div>
                    }
                  </dl>
                </section>
                <mk-document-totals [currency]="cur" [subtotal]="r.gross" [discount]="r.discount" [taxes]="taxTotals()" [total]="r.total" />
              </div>

              <section class="card" aria-labelledby="r-lines">
                <h2 id="r-lines"><mk-icon name="list" [size]="18" />{{ 'pos.receipts.lines' | t }}</h2>
                <div class="table-wrap">
                  <table class="table">
                    <thead>
                      <tr>
                        <th scope="col">#</th>
                        <th scope="col">{{ 'pos.fields.item' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.fields.quantity' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.receipts.unitPrice' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.receipts.discount' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.receipts.net' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.receipts.tax' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.receipts.total' | t }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (l of r.lines; track l.id) {
                        <tr>
                          <td><bdi dir="ltr" class="mk-num">{{ l.lineNo }}</bdi></td>
                          <td>
                            <span class="item">{{ itemName(l) }}</span>
                            <span class="sub"><bdi dir="ltr">{{ l.itemCode }}</bdi>
                              @if (l.barcode) {
                                · <mk-icon name="barcode" [size]="12" /> <bdi dir="ltr">{{ l.barcode }}</bdi>
                              }
                            </span>
                            <span class="marks">
                              @if (l.scaleWeight !== null) {
                                <mk-badge tone="neutral"><mk-icon name="scale" [size]="12" /><bdi dir="ltr" class="mk-num">{{ l.scaleWeight | mkQty: 3 }}</bdi></mk-badge>
                              }
                              @if (l.priceChanged) {
                                <mk-badge tone="warning">{{ 'pos.flags.priceChanged' | t }}</mk-badge>
                              }
                              @if (l.isFree) {
                                <mk-badge tone="success">{{ 'pos.receipts.free' | t }}</mk-badge>
                              }
                              @if (l.returned > 0) {
                                <mk-badge tone="attention">{{ 'pos.receipts.returned' | t: { quantity: l.returned } }}</mk-badge>
                              }
                            </span>
                          </td>
                          <td class="num"><bdi dir="ltr" class="mk-num">{{ l.quantity | mkQty }}</bdi></td>
                          <td class="num">
                            <bdi dir="ltr" class="mk-num">{{ l.unitPrice | mkAmount: cur }}</bdi>
                            @if (l.listPrice !== null && l.listPrice !== l.unitPrice) {
                              <span class="sub"><s><bdi dir="ltr" class="mk-num">{{ l.listPrice | mkAmount: cur }}</bdi></s></span>
                            }
                          </td>
                          <td class="num">
                            <bdi dir="ltr" class="mk-num">{{ l.discountAmount | mkAmount: cur }}</bdi>
                            @if (l.manualDiscountPercent) {
                              <span class="sub"><bdi dir="ltr" class="mk-num">{{ l.manualDiscountPercent | mkNumber }}%</bdi></span>
                            }
                          </td>
                          <td class="num"><bdi dir="ltr" class="mk-num">{{ l.net | mkAmount: cur }}</bdi></td>
                          <td class="num"><bdi dir="ltr" class="mk-num">{{ l.tax | mkAmount: cur }}</bdi></td>
                          <td class="num"><bdi dir="ltr" class="mk-num strong">{{ l.total | mkAmount: cur }}</bdi></td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              </section>

              <div class="cards">
                <section class="card" aria-labelledby="r-pay">
                  <h2 id="r-pay"><mk-icon name="wallet" [size]="18" />{{ (r.kind === 'Return' ? 'pos.receipts.refunds' : 'pos.receipts.payments') | t }}</h2>
                  <table class="table">
                    <thead>
                      <tr>
                        <th scope="col">{{ 'pos.shifts.tender' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.receipts.tendered' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.receipts.applied' | t }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (p of r.payments; track $index) {
                        <tr>
                          <th scope="row">{{ methodName(r, p) }} <span class="sub">{{ 'pos.paymentKind.' + p.kind | t }}@if (p.reference) { · <bdi dir="ltr">{{ p.reference }}</bdi>}</span></th>
                          <td class="num"><bdi dir="ltr" class="mk-num">{{ p.tendered | mkAmount: cur }}</bdi></td>
                          <td class="num"><bdi dir="ltr" class="mk-num">{{ p.amount | mkAmount: cur }}</bdi></td>
                        </tr>
                      } @empty {
                        <tr><td colspan="3" class="muted">{{ 'pos.receipts.onAccount' | t }}</td></tr>
                      }
                    </tbody>
                    <tfoot>
                      <tr><td>{{ 'pos.receipts.change' | t }}</td><td></td><td class="num"><bdi dir="ltr" class="mk-num">{{ r.change | mkAmount: cur }}</bdi></td></tr>
                    </tfoot>
                  </table>
                </section>

                <section class="card" aria-labelledby="r-taxes">
                  <h2 id="r-taxes"><mk-icon name="badge-percent" [size]="18" />{{ 'pos.receipts.taxes' | t }}</h2>
                  <table class="table">
                    <thead>
                      <tr>
                        <th scope="col">{{ 'pos.shifts.taxCode' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.receipts.taxBase' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.receipts.tax' | t }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (x of r.taxes; track $index) {
                        <tr>
                          <th scope="row"><bdi dir="ltr">{{ x.code }}</bdi> <span class="sub"><bdi dir="ltr" class="mk-num">{{ x.rate | mkNumber }}%</bdi></span></th>
                          <td class="num"><bdi dir="ltr" class="mk-num">{{ x.baseAmount | mkAmount: cur }}</bdi></td>
                          <td class="num"><bdi dir="ltr" class="mk-num">{{ x.taxAmount | mkAmount: cur }}</bdi></td>
                        </tr>
                      } @empty {
                        <tr><td colspan="3" class="muted">{{ 'pos.shifts.noTaxes' | t }}</td></tr>
                      }
                    </tbody>
                  </table>
                </section>
              </div>

              @if (r.eReceipt; as e) {
                <section class="card" aria-labelledby="r-ereceipt">
                  <div class="card-head">
                    <h2 id="r-ereceipt"><mk-icon name="qrcode" [size]="18" />{{ 'pos.eReceipts.one' | t }}</h2>
                    <a class="link" routerLink="/pos/e-receipts" [queryParams]="{ id: e.id }">{{ 'pos.eReceipts.openAll' | t }}</a>
                  </div>
                  <mk-pos-ereceipt-details [eReceipt]="e" [currency]="cur" />
                </section>
              }
              <!-- The sales document's entries: a sale posts its cost of goods per receipt, so its entries need the cost permission too. -->
              <mk-pos-journal-entries [sourceType]="r.kind === 'Sale' ? 'sa.posSale' : 'sa.creditNote'" [sourceId]="r.kind === 'Sale' ? r.id : r.creditNoteId" [currency]="cur" [costSensitive]="true" />
            </div>
          }
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styles: [
    POS_STYLES,
    `
      .top { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr) minmax(min(300px, 100%), 380px); align-items: start; }
      @media (max-width: 960px) { .top { grid-template-columns: minmax(0, 1fr); } }
      .item { display: block; }
      .marks { display: flex; flex-wrap: wrap; gap: 4px; margin-block-start: 4px; }
      .marks:empty { display: none; }
      .strong { font-weight: 600; }
      .table th[scope='row'] { font: var(--mk-body-m); color: var(--mk-on-surface); white-space: normal; }
      .facts .sub { margin-inline-start: 6px; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
      a.link.on { color: inherit; text-decoration: underline; }
    `,
  ],
})
export class ReceiptPage implements OnInit {
  private readonly api = inject(PosApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly session = inject(SessionService);
  private readonly page = inject(PageService);
  private readonly lookups = inject(Lookups);
  protected readonly names = inject(PosNames);
  protected readonly module = POS_MODULE;

  readonly id = input.required<string>();
  protected readonly receipt = signal<PosReceiptDto | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly printing = signal(false);
  protected readonly customerName = signal('');

  protected readonly canShifts = this.session.can('pos.shifts.view', POS_MODULE);
  protected readonly canCreditNotes = this.session.can('sa.creditNotes.view', 'sales');
  protected readonly state = computed<ViewState>(() => (this.error() && !this.receipt() ? 'error' : this.receipt() ? 'content' : 'loading'));
  protected readonly title = computed(() => {
    const r = this.receipt();
    return r ? this.i18n.t(r.kind === 'Return' ? 'pos.receipts.returnTitle' : 'pos.receipts.saleTitle', { number: r.number }) : this.i18n.t('pos.receipts.receipt');
  });
  protected readonly taxTotals = computed<TaxTotal[]>(() => (this.receipt()?.taxes ?? []).map((t) => ({ code: t.code, label: t.code, rate: t.rate, amount: t.taxAmount })));

  ngOnInit(): void {
    void this.load();
    void this.names.loadTerminals();
  }

  protected async load(): Promise<void> {
    this.error.set(null);
    try {
      const r = await this.api.receipt(this.id());
      this.receipt.set(r);
      this.page.setTitle(this.title());
      void this.names.loadUsers([r.cashierId, r.overrideBy]);
      if (r.customerId) {
        void this.lookups.partner(r.customerId).then(
          (p) => this.customerName.set(p ? `${p.code} · ${this.i18n.name(p)}` : ''),
          () => undefined,
        );
      }
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    }
  }

  protected itemName(l: { itemNameAr: string; itemNameEn: string }): string {
    return this.i18n.name({ nameAr: l.itemNameAr, nameEn: l.itemNameEn });
  }

  /** A tender's name from its terminal (the key when the terminal is not readable). */
  protected methodName(r: PosReceiptDto, p: ReceiptPaymentDto): string {
    const method = this.names.terminal(r.terminalId)?.paymentMethods.find((m) => m.key === p.methodKey);
    return method ? this.i18n.name(method) : p.methodKey;
  }

  protected overrideKind(kind: string): string {
    return this.i18n.has(`pos.overrideKind.${kind}`) ? this.i18n.t(`pos.overrideKind.${kind}`) : kind;
  }

  protected async reprint(): Promise<void> {
    this.printing.set(true);
    try {
      const file = await this.api.printReceipt(this.id());
      printBlob(file.blob);
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.printing.set(false);
    }
  }
}
