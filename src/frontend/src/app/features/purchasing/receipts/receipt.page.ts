import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { ReceiptDto, ReceiptLineDto, ReceiptLotBody, SaveReceiptBody } from '../../../core/api/api-purchasing.types';
import { QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { LineCell } from '../../../shared/lines/line-editor';
import { FixedColumn, PuFixedLines } from '../shared/pu-fixed-lines';
import { ExchangeRateField, LocationPicker, Scanner } from '../../../shared/pickers';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { BillFromDialog, BillSource } from '../bills/bill-from-dialog';
import { PU_TYPES, PURCHASING_MODULE } from '../purchasing.access';
import { PuDocShell, PuDocumentPage } from '../shared/pu-document';
import { PuJournal } from '../shared/pu-journal';
import { LotsDialog } from './lots-dialog';
import { applyScan, lotsMatch } from './receipt-lots';
import { ReturnDialog } from './return-dialog';
import { displayNumber } from '../../../shared/document/lifecycle';

export type ReceiptLineForm = FormGroup<{
  id: FormControl<string | null>;
  orderLineId: FormControl<string>;
  itemId: FormControl<string | null>;
  description: FormControl<string>;
  unitId: FormControl<string | null>;
  quantity: FormControl<number | null>;
  locationId: FormControl<string | null>;
  lots: FormControl<ReceiptLotBody[]>;
}>;

function receiptLineForm(l: ReceiptLineDto): ReceiptLineForm {
  return new FormGroup({
    id: new FormControl<string | null>(l.id),
    orderLineId: new FormControl(l.orderLineId, { nonNullable: true }),
    itemId: new FormControl<string | null>(l.itemId),
    description: new FormControl(l.description ?? '', { nonNullable: true }),
    unitId: new FormControl<string | null>(l.unitId),
    quantity: new FormControl<number | null>(l.quantity, [Validators.required, Validators.min(0)]),
    locationId: new FormControl<string | null>(l.locationId),
    lots: new FormControl<ReceiptLotBody[]>(
      l.lots.map((x) => ({ quantity: x.quantity, batchNumber: x.batchNumber, productionDate: x.productionDate, expiryDate: x.expiryDate, serialNumbers: x.serialNumbers.length ? x.serialNumbers : null })),
      { nonNullable: true },
    ),
  });
}

/**
 * A goods receipt (SPEC §6 step 4, `/purchasing/receipts/:id`), always copied from a released
 * order: the storekeeper types or scans what really came, with batches, expiry dates, serial
 * numbers and bins. Within the over / under tolerance it posts (in a one-step warehouse) or goes to
 * the warehouse's 2- or 3-step flow, whose completion posts it; above the over-receipt tolerance it
 * needs the "receive above the tolerance" permission. Purchase prices stay hidden from users who
 * may not see them (the storekeeper receives without prices).
 */
@Component({
  selector: 'mk-pu-receipt-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    QuantityPipe,
    CanDirective,
    PuDocShell,
    PuJournal,
    PuFixedLines,
    LineCell,
    FormSection,
    EnterNext,
    Field,
    MkInput,
    MkDatePicker,
    MkButton,
    Badge,
    Icon,
    ExchangeRateField,
    LocationPicker,
    Scanner,
    LotsDialog,
    ReturnDialog,
    BillFromDialog,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-pu-doc-shell [page]="this" (mkScanner)="onScan($event)">
      @if (editable() && multiStep() && !doc()?.flowId) {
        <ng-container puActions>
          <button *mkCan="'pu.receipts.post'; module: module" type="button" mkButton="filled" [loading]="starting()" (click)="startFlow()"><mk-icon name="warehouse" />{{ 'purchasing.receipt.toWarehouse' | t }}</button>
        </ng-container>
      } @else if (posted()) {
        <ng-container puActions>
          <button *mkCan="'pu.bills.create'; module: module" type="button" mkButton="filled" (click)="billing.set(true)"><mk-icon name="receipt" />{{ 'purchasing.receipt.bill' | t }}</button>
          <button *mkCan="'pu.returns.create'; module: module" type="button" mkButton="tonal" (click)="returning.set(true)"><mk-icon name="package-minus" />{{ 'purchasing.receipt.return' | t }}</button>
          <a *mkCan="'pu.landedCosts.create'; module: module" mkButton="outlined" [routerLink]="landedRoute" [queryParams]="{ receipt: doc()!.id }"><mk-icon name="ship" />{{ 'purchasing.receipt.landedCost' | t }}</a>
        </ng-container>
      }

      <ng-container puSmart>
        @if (doc(); as d) {
          <a class="chip" [routerLink]="[orderRoute, d.orderId]"><mk-icon name="file-text" [size]="16" />{{ 'purchasing.types.order' | t }}</a>
          @if (d.flowId && d.status === 'Draft') {
            <mk-badge tone="attention"><mk-icon name="warehouse" [size]="14" />{{ 'purchasing.receipt.inWarehouse' | t }}</mk-badge>
          }
        }
      </ng-container>

      <ng-container puBanners>
        @if (doc()?.flowId && status() === 'Draft') {
          <div class="banner">
            <mk-icon name="warehouse" [size]="18" /><span>{{ 'purchasing.receipt.flowStarted' | t }}</span>
            <a *mkCan="'inv.flows.view'; module: 'inventory'" mkButton="text" [routerLink]="['/inventory/flows', doc()!.flowId]">{{ 'purchasing.receipt.openFlow' | t }}</a>
          </div>
        } @else if (editable()) {
          <p class="help"><mk-icon name="info-circle" [size]="16" />{{ (multiStep() ? 'purchasing.receipt.helpFlow' : 'purchasing.receipt.help') | t }}</p>
        }
      </ng-container>

      <form puHeader mkEnterNext [formGroup]="form" (ngSubmit)="save()" novalidate>
        <mk-form-section [title]="'purchasing.receipt.header' | t">
          <div class="facts wide">
            <div><span>{{ 'purchasing.fields.vendor' | t }}</span><strong>{{ names.partner(doc()?.vendorId) }}</strong></div>
            <div><span>{{ 'purchasing.fields.warehouse' | t }}</span><strong>{{ names.warehouse(doc()?.warehouseId, doc()?.companyId) }}</strong></div>
            <div><span>{{ 'purchasing.fields.currency' | t }}</span><strong><bdi dir="ltr">{{ doc()?.currencyCode }}</bdi></strong></div>
          </div>
          <mk-field for="grn-date" [label]="'purchasing.fields.date' | t" [control]="form.controls.documentDate" required>
            <mk-date-picker inputId="grn-date" formControlName="documentDate" [readonly]="!editable()" [clearable]="false" />
          </mk-field>
          <mk-field for="grn-note" [label]="'purchasing.fields.vendorDeliveryNote' | t" [control]="form.controls.vendorDeliveryNote">
            <input mkInput id="grn-note" formControlName="vendorDeliveryNote" [readonly]="!editable()" dir="auto" />
          </mk-field>
          @if (prices() && doc()?.currencyCode !== baseCurrency()) {
            <mk-field for="grn-rate" [label]="'purchasing.fields.exchangeRate' | t" [control]="form.controls.exchangeRate">
              <mk-exchange-rate inputId="grn-rate" formControlName="exchangeRate" [currency]="doc()?.currencyCode ?? null" [date]="form.controls.documentDate.value" [companyId]="doc()?.companyId ?? null" [baseCurrency]="baseCurrency()" [readonly]="!editable()" keep />
            </mk-field>
          }
          <mk-field for="grn-reference" [label]="'purchasing.fields.reference' | t" [control]="form.controls.reference">
            <input mkInput id="grn-reference" formControlName="reference" [readonly]="!editable()" dir="auto" />
          </mk-field>
          <mk-field for="grn-notes" class="wide" [label]="'purchasing.fields.notes' | t" [control]="form.controls.notes">
            <textarea mkInput autosize id="grn-notes" formControlName="notes" rows="2" [readonly]="!editable()" dir="auto"></textarea>
          </mk-field>
        </mk-form-section>
        @if (editable()) {
          <div class="scan mk-panel">
            <mk-icon name="scan-barcode" [size]="20" />
            <label class="mk-visually-hidden" for="grn-scan">{{ 'purchasing.receipt.scanLabel' | t }}</label>
            <input mkInput id="grn-scan" class="scan-input" [placeholder]="'purchasing.receipt.scanPlaceholder' | t" dir="ltr" autocomplete="off" (keydown.enter)="scanTyped($event)" />
            <span class="scan-hint">{{ 'purchasing.receipt.scanHint' | t }}</span>
          </div>
        }
      </form>

      <mk-pu-fixed-lines
        puLines
        [lines]="form.controls.lines"
        [columns]="columns()"
        [currency]="doc()?.currencyCode ?? null"
        [serverErrors]="serverErrors()"
        [records]="doc()?.lines ?? null"
        [readonly]="!editable()"
      >
        <ng-template mkLineCell="locationId" let-line let-index="index" let-readonly="readonly">
          <mk-location-picker [formControl]="line.controls.locationId" [warehouseId]="doc()?.warehouseId ?? null" [companyId]="doc()?.companyId ?? null" [readonly]="readonly" [ariaLabel]="('purchasing.receipt.bin' | t) + ' ' + (index + 1)" clearable />
        </ng-template>
        <ng-template mkLineCell="lots" let-line let-index="index" let-readonly="readonly">
          @if (tracked(line)) {
            <button type="button" mkButton="text" size="sm" class="lots" [class.bad]="!lotsOk(line)" (click)="openLots(line)">
              <mk-icon name="layers" [size]="16" />
              @if (line.controls.lots.value.length) {
                {{ 'purchasing.receipt.lots.count' | t: { count: line.controls.lots.value.length } }}
              } @else {
                {{ (readonly ? 'purchasing.receipt.lots.none' : 'purchasing.receipt.lots.enter') | t }}
              }
            </button>
          }
        </ng-template>
      </mk-pu-fixed-lines>

      <div puTotals class="summary mk-panel">
        <div><span>{{ 'purchasing.receipt.totalQuantity' | t }}</span><bdi dir="ltr" class="mk-num">{{ totalQuantity() | mkQty }}</bdi></div>
      </div>

      <mk-pu-journal puBelow [entries]="doc()?.ledgerEntries ?? []" [currency]="baseCurrency()" />
    </mk-pu-doc-shell>

    <mk-pu-lots-dialog
      [(visible)]="lotsOpen"
      [itemName]="lotsItem()"
      [tracking]="lotsTracking()"
      [hasExpiry]="lotsExpiry()"
      [quantity]="lotsQuantity()"
      [value]="lotsValue()"
      [readonly]="!editable()"
      (changed)="setLots($event)"
    />
    @if (doc(); as d) {
      <mk-pu-return-dialog [(visible)]="returning" [receipt]="d" (created)="openDocument(returnRoute, $event)" />
      <mk-pu-bill-from-dialog [(visible)]="billing" mode="receipts" [source]="billSource()" (created)="openDocument(billRoute, $event)" />
    }
  `,
  styles: `
    :host { display: block; }
    .help { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .banner span { flex: 1; }
    .banner { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 14px; border-radius: var(--mk-field-radius); background: var(--mk-attention-container, var(--mk-tertiary-container)); color: var(--mk-on-attention-container, var(--mk-on-tertiary-container)); font: var(--mk-body-m); }
    .chip { display: inline-flex; align-items: center; gap: 6px; min-block-size: 32px; padding: 4px 12px; border-radius: 999px; border: 1px solid var(--mk-outline-variant); color: var(--mk-on-surface); font: var(--mk-label-l); text-decoration: none; }
    .chip:hover { background: var(--mk-hover-layer); }
    .chip:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .facts { display: flex; flex-wrap: wrap; gap: 8px 32px; }
    .facts div { display: grid; gap: 2px; }
    .facts span { color: var(--mk-on-surface-variant); font: var(--mk-label-m); }
    .facts strong { font: var(--mk-title-s); }
    .scan { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-block-start: 12px; padding: 10px 14px; border-radius: var(--mk-card-radius); }
    .scan-input { flex: 1 1 220px; max-inline-size: 360px; }
    .scan-hint { color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .lots.bad { color: var(--mk-error); }
    .summary { display: grid; gap: 6px; padding: 12px 16px; border-radius: var(--mk-card-radius); font: var(--mk-body-m); }
    .summary div { display: flex; justify-content: space-between; gap: 12px; }
  `,
})
export class ReceiptPage extends PuDocumentPage<ReceiptDto, SaveReceiptBody> {
  readonly type = PU_TYPES.receipt;
  protected readonly module = PURCHASING_MODULE;
  protected readonly orderRoute = PU_TYPES.order.route;
  protected readonly returnRoute = PU_TYPES.return.route;
  protected readonly billRoute = PU_TYPES.bill.route;
  protected readonly landedRoute = `${PU_TYPES.landedCost.route}/new`;

  protected readonly starting = signal(false);
  protected readonly returning = signal(false);
  protected readonly billing = signal(false);
  protected readonly lotsOpen = signal(false);
  private readonly lotsLine = signal<ReceiptLineForm | null>(null);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    documentDate: ['', Validators.required],
    vendorDeliveryNote: ['', Validators.maxLength(100)],
    exchangeRate: [null as number | null],
    reference: ['', Validators.maxLength(100)],
    description: ['', Validators.maxLength(500)],
    notes: ['', Validators.maxLength(2000)],
    lines: new FormArray<ReceiptLineForm>([]),
  });

  protected readonly multiStep = computed(() => (this.doc()?.flowSteps ?? 1) > 1);
  protected readonly posted = computed(() => this.status() === 'Posted' && !this.doc()?.reversalOfId);
  protected readonly totalQuantity = computed(() => {
    this.tick();
    return this.form.controls.lines.getRawValue().reduce((s, l) => s + (l.quantity ?? 0), 0);
  });
  protected readonly billSource = computed<BillSource | null>(() => {
    const d = this.doc();
    return d ? { mode: 'receipts', vendorId: d.vendorId, receiptIds: [d.id], label: this.i18n.t('purchasing.billFrom.fromReceipt', { number: displayNumber(d) }) } : null;
  });

  protected readonly columns = computed<FixedColumn<ReceiptLineForm>[]>(() => {
    const base = this.baseCurrency();
    const columns: FixedColumn<ReceiptLineForm>[] = [
      { field: 'itemId', headerKey: 'lines.item', kind: 'item' },
      { field: 'unitId', headerKey: 'lines.unit', kind: 'unit', width: '110px' },
      { field: 'quantity', headerKey: 'purchasing.receipt.received', kind: 'quantity', width: '140px', total: true },
      { field: 'locationId', headerKey: 'purchasing.receipt.bin', kind: 'custom', width: '200px' },
      { field: 'lots', headerKey: 'purchasing.receipt.lots.column', kind: 'custom', width: '150px' },
      { field: 'unitPrice', headerKey: 'lines.unitPrice', kind: 'computed', format: 'money', width: '120px', sensitive: SENSITIVE.viewPurchasePrice, value: (l) => this.line(l)?.unitPrice ?? null },
      { field: 'valueBase', headerKey: 'purchasing.receipt.valueBase', kind: 'computed', format: 'money', width: '130px', total: true, currency: () => base, sensitive: SENSITIVE.viewPurchasePrice, value: (l) => this.line(l)?.valueBase ?? null },
    ];
    if (this.status() === 'Posted') {
      columns.push(
        { field: 'billed', headerKey: 'purchasing.order.billed', kind: 'computed', format: 'quantity', width: '96px', value: (l) => this.line(l)?.billed ?? null },
        { field: 'returned', headerKey: 'purchasing.receipt.returned', kind: 'computed', format: 'quantity', width: '96px', value: (l) => this.line(l)?.returned ?? null },
      );
    }
    return columns;
  });

  protected readonly lotsItem = computed(() => this.names.item(this.lotsLine()?.controls.itemId.value));
  protected readonly lotsTracking = computed(() => this.names.itemRecord(this.lotsLine()?.controls.itemId.value)?.tracking ?? 'Batch');
  protected readonly lotsExpiry = computed(() => this.names.itemRecord(this.lotsLine()?.controls.itemId.value)?.hasExpiry ?? true);
  protected readonly lotsQuantity = computed(() => {
    this.tick();
    return this.lotsLine()?.controls.quantity.value ?? null;
  });
  protected readonly lotsValue = computed(() => {
    this.tick();
    return this.lotsLine()?.controls.lots.value ?? [];
  });

  constructor() {
    super();
    this.init(this.form);
  }

  protected override allowsPosting(): boolean {
    return !this.multiStep();
  }

  private line(form: ReceiptLineForm): ReceiptLineDto | undefined {
    const id = form.controls.id.value;
    return id ? this.doc()?.lines.find((l) => l.id === id) : undefined;
  }

  protected tracked(line: ReceiptLineForm): boolean {
    const item = this.names.itemRecord(line.controls.itemId.value);
    return !!item && (item.tracking !== 'None' || item.hasExpiry) ? true : line.controls.lots.value.length > 0;
  }

  protected lotsOk(line: ReceiptLineForm): boolean {
    return lotsMatch(line.controls.quantity.value, line.controls.lots.value);
  }

  protected openLots(line: ReceiptLineForm): void {
    this.lotsLine.set(line);
    this.lotsOpen.set(true);
  }

  protected setLots(lots: ReceiptLotBody[]): void {
    const line = this.lotsLine();
    if (!line) return;
    line.controls.lots.setValue(lots);
    line.markAsDirty();
  }

  protected fetch(id: string) {
    return this.api.receipt(id);
  }

  protected create(): Promise<ReceiptDto> {
    return Promise.reject(new Error('A receipt is copied from its order'));
  }

  protected update(id: string, body: SaveReceiptBody) {
    return this.api.updateReceipt(id, body);
  }

  protected startNew(): void {
    this.form.setControl('lines', new FormArray<ReceiptLineForm>([]));
  }

  protected apply(doc: ReceiptDto): void {
    this.form.reset({
      documentDate: doc.documentDate,
      vendorDeliveryNote: doc.vendorDeliveryNote ?? '',
      exchangeRate: doc.exchangeRate,
      reference: doc.reference ?? '',
      description: doc.description ?? '',
      notes: doc.notes ?? '',
    });
    this.form.setControl('lines', new FormArray<ReceiptLineForm>(doc.lines.map((l) => receiptLineForm(l))));
    // The items' tracking (batch, serial, expiry) for the lots column.
    for (const l of doc.lines) this.names.itemRecord(l.itemId);
  }

  protected override check(): string | null {
    const bad = this.form.controls.lines.controls.findIndex((l) => !lotsMatch(l.controls.quantity.value, l.controls.lots.value));
    return bad >= 0 ? this.i18n.t('purchasing.receipt.lots.lineMismatch', { line: bad + 1 }) : null;
  }

  protected body(): SaveReceiptBody {
    const v = this.form.getRawValue();
    return {
      documentDate: v.documentDate,
      vendorDeliveryNote: v.vendorDeliveryNote.trim() || null,
      exchangeRate: this.prices() ? v.exchangeRate : null,
      reference: v.reference.trim() || null,
      description: v.description.trim() || null,
      notes: v.notes.trim() || null,
      lines: v.lines.map((l) => ({ id: l.id, orderLineId: l.orderLineId, quantity: l.quantity ?? 0, locationId: l.locationId, lots: l.lots.length ? l.lots : null })),
      rowVersion: this.doc()?.rowVersion ?? null,
    };
  }

  /** A code typed into the scan box (Enter). */
  protected scanTyped(event: Event): void {
    const input = event.target as HTMLInputElement;
    const code = input.value.trim();
    event.preventDefault();
    // The scan box keeps the focus (the header form would move it on).
    event.stopPropagation();
    if (!code) return;
    input.value = '';
    void this.onScan(code);
  }

  /** A hardware scan anywhere on the page, or a typed code: the line of the item gets the quantity (and batch, expiry, serial). */
  async onScan(code: string): Promise<void> {
    const doc = this.doc();
    if (!doc || !this.editable()) return;
    try {
      const scan = await this.api.scan(doc.id, code);
      const line = this.form.controls.lines.controls.find((l) => l.controls.id.value === scan.lineId);
      if (!line) return;
      const next = applyScan(line.controls.quantity.value, line.controls.lots.value, scan);
      if (!next) {
        this.toast(this.i18n.t('purchasing.receipt.serialTwice', { serial: scan.serialNumber ?? '' }));
        return;
      }
      line.controls.quantity.setValue(next.quantity);
      line.controls.lots.setValue(next.lots);
      line.markAsDirty();
      this.notify.success('purchasing.receipt.scanned', { item: scan.itemCode, line: scan.lineNo, quantity: next.quantity });
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  protected async startFlow(): Promise<void> {
    const doc = this.doc();
    if (!doc) return;
    if (!(await this.saveFirst())) return;
    this.starting.set(true);
    try {
      const flow = await this.api.startFlow(doc.id);
      this.notify.success('purchasing.receipt.flowCreated', { number: flow.number });
      await this.refresh();
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.starting.set(false);
    }
  }

}
