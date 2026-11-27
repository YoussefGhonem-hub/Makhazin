import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { PartnerLookupItem } from '../../../core/api/api-partners.types';
import type { BillDto, BillLineDto, BillLineKind, OrderDto, ReceiptDto, SaveBillBody } from '../../../core/api/api-purchasing.types';
import { currencyDecimals } from '../../../core/i18n/format';
import { AmountPipe, DatePipe, NumberPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { DocumentTotals } from '../../../shared/document/document-totals';
import { LineCell, LineEditor } from '../../../shared/lines/line-editor';
import type { LineColumn, LineItemEvent } from '../../../shared/lines/line-editor.types';
import { itemLineAmounts } from '../../../shared/lines/line-math';
import { taxPreview } from '../../../shared/lines/tax-preview';
import { CurrencyPicker, ExchangeRateField, PartnerPicker } from '../../../shared/pickers';
import { SensitiveDirective } from '../../../shared/security/sensitive';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MenuItem, MkMenuButton } from '../../../shared/ui/menu';
import type { SelectOption } from '../../../shared/ui/options';
import { MkSelect } from '../../../shared/ui/select';
import { MkSwitch } from '../../../shared/ui/switch';
import { PU_LINKS, PU_PAY_PERMISSION, PU_TYPES, PURCHASING_MODULE, PURCHASING_SENSITIVE } from '../purchasing.access';
import { PuDocShell, PuDocumentPage, todayIso } from '../shared/pu-document';
import { PuJournal } from '../shared/pu-journal';
import { purchaseTaxRequest, purchaseTotals } from '../shared/pu-taxes';
import { billPayment, matchRows, sourcesOf } from './three-way-match';

export type BillLineForm = FormGroup<{
  id: FormControl<string | null>;
  kind: FormControl<BillLineKind>;
  receiptLineId: FormControl<string | null>;
  orderLineId: FormControl<string | null>;
  itemId: FormControl<string | null>;
  description: FormControl<string>;
  accountId: FormControl<string | null>;
  unitId: FormControl<string | null>;
  quantity: FormControl<number | null>;
  unitPrice: FormControl<number | null>;
  discountPercent: FormControl<number | null>;
  taxCodeIds: FormControl<string[]>;
  taxCategoryId: FormControl<string | null>;
  withholdingTaxCodeId: FormControl<string | null>;
  noWithholding: FormControl<boolean>;
  costCenterId: FormControl<string | null>;
  projectId: FormControl<string | null>;
}>;

export function billLineForm(l: Partial<BillLineDto> & { costCenterId?: string | null; projectId?: string | null } = {}): BillLineForm {
  return new FormGroup({
    id: new FormControl<string | null>(l.id ?? null),
    kind: new FormControl<BillLineKind>(l.kind ?? 'Expense', { nonNullable: true }),
    receiptLineId: new FormControl<string | null>(l.receiptLineId ?? null),
    orderLineId: new FormControl<string | null>(l.orderLineId ?? null),
    itemId: new FormControl<string | null>(l.itemId ?? null),
    description: new FormControl(l.description ?? '', { nonNullable: true, validators: [Validators.maxLength(300)] }),
    accountId: new FormControl<string | null>(l.accountId ?? null),
    unitId: new FormControl<string | null>(l.unitId ?? null),
    quantity: new FormControl<number | null>(l.quantity ?? null, [Validators.min(0)]),
    unitPrice: new FormControl<number | null>(l.unitPrice ?? null, [Validators.min(0)]),
    discountPercent: new FormControl<number | null>(l.discountPercent ?? null, [Validators.min(0), Validators.max(100)]),
    taxCodeIds: new FormControl<string[]>(l.taxCodeIds ?? [], { nonNullable: true }),
    taxCategoryId: new FormControl<string | null>(l.taxCategoryId ?? null),
    withholdingTaxCodeId: new FormControl<string | null>(l.withholdingTaxCodeId ?? null),
    noWithholding: new FormControl(l.noWithholding ?? false, { nonNullable: true }),
    costCenterId: new FormControl<string | null>(l.costCenterId ?? null),
    projectId: new FormControl<string | null>(l.projectId ?? null),
  });
}

const linked = (l: BillLineForm) => !!l.controls.receiptLineId.value || !!l.controls.orderLineId.value;
const blank = (l: BillLineForm) => {
  const v = l.getRawValue();
  return !linked(l) && !v.itemId && !v.accountId && !v.description.trim() && !v.quantity;
};

/**
 * A vendor bill (SPEC §6 step 5, `/purchasing/bills/:id`): copied from receipts or an order, or a
 * service / expense bill with no receipt. Posting runs the three-way match (order vs receipt vs
 * bill, quantity and price, with the tolerances): a difference above them posts the bill but puts
 * it on payment hold until someone with the permission releases it, or a debit note resolves it.
 * A posted bill shows what was paid and what remains, and Pay opens the treasury payment voucher
 * for it.
 */
@Component({
  selector: 'mk-pu-bill-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    AmountPipe,
    DatePipe,
    NumberPipe,
    QuantityPipe,
    CanDirective,
    SensitiveDirective,
    PuDocShell,
    PuJournal,
    LineEditor,
    LineCell,
    DocumentTotals,
    FormSection,
    EnterNext,
    Field,
    MkInput,
    MkSelect,
    MkSwitch,
    MkDatePicker,
    MkDialog,
    MkDialogFooter,
    MkButton,
    MkMenuButton,
    Badge,
    Icon,
    PartnerPicker,
    CurrencyPicker,
    ExchangeRateField,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-pu-doc-shell [page]="this">
      @if (posted()) {
        <ng-container puActions>
          @if (canPay()) {
            <a *mkCan="pay.permission; module: pay.module" mkButton="filled" [routerLink]="payLink().url" [queryParams]="payLink().queryParams"><mk-icon name="hand-coins" />{{ 'purchasing.bill.pay' | t }}</a>
          }
          @if (onHold()) {
            <button *mkCan="releaseKey; module: module" type="button" mkButton="tonal" (click)="openRelease()"><mk-icon name="lock-open" />{{ 'purchasing.hold.release' | t }}</button>
          }
          @if (moreItems().length) {
            <mk-menu-button [items]="moreItems()" [text]="'purchasing.bill.manage' | t" [label]="'purchasing.bill.manage' | t" icon="coins" />
          }
        </ng-container>
      }

      <ng-container puSmart>
        @switch (doc()?.matchStatus) {
          @case ('Matched') {
            <mk-badge tone="success"><mk-icon name="check-circle" [size]="14" />{{ 'purchasing.match.status.Matched' | t }}</mk-badge>
          }
          @case ('Exceptions') {
            <mk-badge tone="warning"><mk-icon name="exclamation-triangle" [size]="14" />{{ 'purchasing.match.status.Exceptions' | t }}</mk-badge>
          }
        }
        @if (payment(); as p) {
          <mk-badge [tone]="p.state === 'paid' ? 'success' : p.state === 'partly' ? 'info' : 'neutral'">{{ 'purchasing.bill.paymentState.' + p.state | t }}</mk-badge>
        }
      </ng-container>

      <ng-container puBanners>
        @if (doc()?.hold; as hold) {
          @if (hold.status === 'Active') {
            <div class="banner danger" role="alert">
              <mk-icon name="pause-circle" [size]="18" />
              <div class="banner-text">
                <strong>{{ 'purchasing.hold.activeTitle' | t }}</strong>
                <span>{{ hold.reason }}</span>
                <span class="small">{{ 'purchasing.hold.activeHelp' | t }}</span>
              </div>
            </div>
          } @else if (hold.status === 'Released') {
            <div class="banner info">
              <mk-icon name="lock-open" [size]="18" />
              <div class="banner-text">
                <strong>{{ 'purchasing.hold.releasedTitle' | t: { date: (hold.releasedAt | mkDate: 'datetime') } }}</strong>
                <span dir="auto">{{ hold.releaseReason }}</span>
              </div>
            </div>
          } @else {
            <div class="banner info">
              <mk-icon name="check-circle" [size]="18" />
              <div class="banner-text"><strong>{{ 'purchasing.hold.resolvedTitle' | t }}</strong></div>
              @if (hold.debitNoteId) {
                <a mkButton="text" size="sm" [routerLink]="[debitNoteRoute, hold.debitNoteId]">{{ 'purchasing.types.debitNote' | t }}</a>
              }
            </div>
          }
        }
        @if (editable()) {
          <p class="help"><mk-icon name="info-circle" [size]="16" />{{ 'purchasing.bill.help' | t }}</p>
        }
      </ng-container>

      <form puHeader mkEnterNext [formGroup]="form" (ngSubmit)="save()" novalidate>
        <mk-form-section [title]="'purchasing.bill.header' | t">
          <mk-field for="bill-vendor" [label]="'purchasing.fields.vendor' | t" [control]="form.controls.vendorId" required>
            <mk-partner-picker inputId="bill-vendor" formControlName="vendorId" role="Vendor" [readonly]="!editable() || hasLinkedLines()" (picked)="onVendor($event)" />
          </mk-field>
          <mk-field for="bill-invoice" [label]="'purchasing.fields.vendorInvoiceNumber' | t" [control]="form.controls.vendorInvoiceNumber" required>
            <input mkInput id="bill-invoice" formControlName="vendorInvoiceNumber" [readonly]="!editable()" dir="ltr" autocomplete="off" />
          </mk-field>
          <mk-field for="bill-invoice-date" [label]="'purchasing.fields.vendorInvoiceDate' | t" [control]="form.controls.vendorInvoiceDate" required>
            <mk-date-picker inputId="bill-invoice-date" formControlName="vendorInvoiceDate" [readonly]="!editable()" [clearable]="false" />
          </mk-field>
          <mk-field for="bill-date" [label]="'purchasing.fields.postingDate' | t" [control]="form.controls.documentDate" required>
            <mk-date-picker inputId="bill-date" formControlName="documentDate" [readonly]="!editable()" [clearable]="false" />
          </mk-field>
          <mk-field for="bill-due" [label]="'purchasing.fields.dueDate' | t" [control]="form.controls.dueDate" [hint]="'purchasing.billFrom.dueHint' | t">
            <mk-date-picker inputId="bill-due" formControlName="dueDate" [readonly]="!editable()" />
          </mk-field>
          <mk-field for="bill-branch" [label]="'purchasing.fields.branch' | t" [control]="form.controls.branchId" required>
            <mk-select inputId="bill-branch" formControlName="branchId" [options]="branchOptions()" />
          </mk-field>
          <mk-field for="bill-currency" [label]="'purchasing.fields.currency' | t" [control]="form.controls.currencyCode">
            <mk-currency-picker inputId="bill-currency" formControlName="currencyCode" [readonly]="!editable() || hasLinkedLines()" />
          </mk-field>
          <mk-field for="bill-rate" [label]="'purchasing.fields.exchangeRate' | t" [control]="form.controls.exchangeRate">
            <mk-exchange-rate inputId="bill-rate" formControlName="exchangeRate" [currency]="currency()" [date]="form.controls.documentDate.value" [companyId]="companyId()" [baseCurrency]="baseCurrency()" [readonly]="!editable()" [keep]="!isNew()" />
          </mk-field>
          <mk-field for="bill-incl" [label]="'purchasing.fields.pricesIncludeTax' | t">
            <mk-switch inputId="bill-incl" formControlName="pricesIncludeTax" [label]="'purchasing.fields.pricesIncludeTaxHint' | t" />
          </mk-field>
          <mk-field for="bill-reference" [label]="'purchasing.fields.reference' | t" [control]="form.controls.reference">
            <input mkInput id="bill-reference" formControlName="reference" [readonly]="!editable()" dir="auto" />
          </mk-field>
          <mk-field for="bill-description" class="wide" [label]="'purchasing.fields.description' | t" [control]="form.controls.description">
            <input mkInput id="bill-description" formControlName="description" [readonly]="!editable()" dir="auto" />
          </mk-field>
          <mk-field for="bill-notes" class="wide" [label]="'purchasing.fields.notes' | t" [control]="form.controls.notes">
            <textarea mkInput autosize id="bill-notes" formControlName="notes" rows="2" [readonly]="!editable()" dir="auto"></textarea>
          </mk-field>
        </mk-form-section>
      </form>

      <mk-line-editor
        puLines
        [lines]="form.controls.lines"
        [columns]="columns()"
        [newLine]="newLine"
        [isBlank]="isBlank"
        [context]="lineContext()"
        [onItem]="fillItem"
        [serverErrors]="serverErrors()"
        [records]="doc()?.lines ?? null"
        [readonly]="!editable()"
      >
        <ng-template mkLineCell="kind" let-line>
          <mk-badge [tone]="line.controls.kind.value === 'Expense' ? 'neutral' : 'info'">{{ 'purchasing.bill.kind.' + line.controls.kind.value | t }}</mk-badge>
        </ng-template>
      </mk-line-editor>

      <div puTotals>
        <mk-document-totals
          *mkSensitive="keys.viewPurchasePrice; of: doc(); field: 'total'"
          [currency]="currency()"
          [baseCurrency]="baseCurrency()"
          [exchangeRate]="form.controls.exchangeRate.value"
          [subtotal]="totals().subtotal"
          [discount]="totals().discount"
          [taxes]="totals().taxes"
          [total]="totals().total"
        />
      </div>

      <div puBelow class="below">
        @if (posted() || doc()?.matchStatus === 'Exceptions') {
          <section class="match mk-panel" aria-labelledby="bill-match-title">
            <header class="section-head">
              <h2 id="bill-match-title"><mk-icon name="git-compare" [size]="18" />{{ 'purchasing.match.title' | t }}</h2>
              <p class="help">{{ 'purchasing.match.help' | t }}</p>
            </header>
            @if (doc()?.matchStatus === 'NotApplicable') {
              <p class="help">{{ 'purchasing.match.notApplicable' | t }}</p>
            } @else {
              <div class="table-wrap">
                <table class="table">
                  <thead>
                    <tr>
                      <th scope="col">#</th>
                      <th scope="col">{{ 'lines.item' | t }}</th>
                      <th scope="col" class="num">{{ 'purchasing.match.ordered' | t }}</th>
                      <th scope="col" class="num">{{ 'purchasing.match.received' | t }}</th>
                      <th scope="col" class="num">{{ 'purchasing.match.billed' | t }}</th>
                      @if (prices()) {
                        <th scope="col" class="num">{{ 'purchasing.match.orderPrice' | t }}</th>
                        <th scope="col" class="num">{{ 'purchasing.match.billPrice' | t }}</th>
                      }
                      <th scope="col">{{ 'purchasing.match.result' | t }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (row of match(); track row.lineId) {
                      <tr [class.exception]="row.state === 'exception'">
                        <td><bdi dir="ltr">{{ row.lineNo | mkNumber }}</bdi></td>
                        <td dir="auto">{{ row.itemId ? names.item(row.itemId) : row.description }}</td>
                        <td class="num"><bdi dir="ltr" class="mk-num">{{ row.ordered === null ? '—' : (row.ordered | mkQty) }}</bdi></td>
                        <td class="num"><bdi dir="ltr" class="mk-num">{{ row.received === null ? '—' : (row.received | mkQty) }}</bdi></td>
                        <td class="num"><bdi dir="ltr" class="mk-num">{{ row.billed | mkQty }}</bdi></td>
                        @if (prices()) {
                          <td class="num"><bdi dir="ltr" class="mk-num">{{ row.orderPrice === null || row.orderPrice === undefined ? '—' : (row.orderPrice | mkAmount: currency()) }}</bdi></td>
                          <td class="num"><bdi dir="ltr" class="mk-num">{{ row.billPrice === null || row.billPrice === undefined ? '—' : (row.billPrice | mkAmount: currency()) }}</bdi></td>
                        }
                        <td>
                          @switch (row.state) {
                            @case ('matched') {
                              <mk-badge tone="success">{{ 'purchasing.match.status.Matched' | t }}</mk-badge>
                            }
                            @case ('na') {
                              <span class="help">{{ 'purchasing.match.expenseLine' | t }}</span>
                            }
                            @default {
                              @for (e of row.exceptions; track e.kind) {
                                <p class="exception-text">
                                  <mk-badge tone="warning">{{ 'purchasing.match.kind.' + e.kind | t }}</mk-badge>
                                  {{ 'purchasing.match.exception' | t: { expected: (e.expected | mkNumber: { maximumFractionDigits: 6 }), actual: (e.actual | mkNumber: { maximumFractionDigits: 6 }), percent: (e.differencePercent | mkNumber: { maximumFractionDigits: 2 }), tolerance: (e.tolerancePercent | mkNumber: { maximumFractionDigits: 2 }) } }}
                                </p>
                              }
                            }
                          }
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          </section>
        }

        @if (payment(); as p) {
          <section class="payment mk-panel" aria-labelledby="bill-payment-title">
            <h2 id="bill-payment-title"><mk-icon name="wallet" [size]="18" />{{ 'purchasing.bill.payment' | t }}</h2>
            <dl class="figures">
              <div *mkSensitive="keys.viewPurchasePrice; of: doc(); field: 'payable'"><dt>{{ 'purchasing.bill.payable' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ p.payable | mkAmount: currency() }}</bdi></dd></div>
              <div *mkSensitive="keys.viewPurchasePrice; of: doc(); field: 'payable'"><dt>{{ 'purchasing.bill.paid' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ p.paid | mkAmount: currency() }}</bdi></dd></div>
              <div *mkSensitive="keys.viewPurchasePrice; of: doc(); field: 'payable'"><dt>{{ 'purchasing.bill.remaining' | t }}</dt><dd><bdi dir="ltr" class="mk-num strong">{{ p.remaining | mkAmount: currency() }}</bdi></dd></div>
              <div><dt>{{ 'purchasing.fields.dueDate' | t }}</dt><dd>{{ p.dueDate ? (p.dueDate | mkDate) : '—' }}</dd></div>
            </dl>
            <p class="help">{{ 'purchasing.bill.paymentsHelp' | t }}</p>
          </section>
        }

        <mk-pu-journal [entries]="doc()?.ledgerEntries ?? []" [currency]="baseCurrency()" />
      </div>
    </mk-pu-doc-shell>

    <mk-dialog [(visible)]="releasing" [header]="'purchasing.hold.releaseTitle' | t: { number: number() }" width="32rem">
      <form id="pu-release-hold" class="dialog-form" [formGroup]="releaseForm" (ngSubmit)="release()" novalidate>
        <p class="help">{{ 'purchasing.hold.releaseText' | t }}</p>
        <mk-field for="pu-release-reason" [label]="'document.reason' | t" [control]="releaseForm.controls.reason" required>
          <textarea mkInput autosize id="pu-release-reason" formControlName="reason" rows="3" dir="auto"></textarea>
        </mk-field>
        @if (releaseError()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ releaseError() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="releasing.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="pu-release-hold" mkButton="filled" [loading]="releasingBusy()"><mk-icon name="lock-open" />{{ 'purchasing.hold.release' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    :host { display: block; }
    .help { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .banner { display: flex; align-items: flex-start; gap: 10px; padding: 10px 14px; border-radius: var(--mk-field-radius); font: var(--mk-body-m); }
    .banner.danger { background: var(--mk-danger); color: var(--mk-on-danger); }
    .banner.info { background: var(--mk-info); color: var(--mk-on-info); }
    .banner-text { display: grid; gap: 2px; flex: 1; }
    .small { font: var(--mk-body-s); opacity: 0.9; }
    .below { display: grid; gap: 16px; }
    .match, .payment { display: grid; gap: 10px; padding: 16px; border-radius: var(--mk-card-radius); }
    .section-head { display: grid; gap: 4px; }
    h2 { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-m); }
    .table-wrap { overflow-x: auto; }
    .table { inline-size: 100%; min-inline-size: 720px; border-collapse: collapse; font: var(--mk-body-m); }
    th { padding: 6px 8px; font: var(--mk-label-m); color: var(--mk-on-surface-variant); text-align: start; border-block-end: 1px solid var(--mk-outline-variant); white-space: nowrap; }
    td { padding: 6px 8px; border-block-end: 1px solid var(--mk-outline-variant); vertical-align: top; }
    .num { text-align: end; }
    tr.exception td { background: var(--mk-warning-container, var(--mk-tertiary-container)); color: var(--mk-on-warning-container, var(--mk-on-tertiary-container)); }
    .exception-text { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0 0 4px; font: var(--mk-body-s); }
    .figures { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px 16px; margin: 0; }
    .figures div { display: grid; gap: 2px; }
    dt { color: var(--mk-on-surface-variant); font: var(--mk-label-m); }
    dd { margin: 0; font: var(--mk-title-s); }
    .strong { font-weight: 700; }
    .dialog-form { display: grid; gap: 14px; }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class BillPage extends PuDocumentPage<BillDto, SaveBillBody> {
  readonly type = PU_TYPES.bill;
  protected readonly module = PURCHASING_MODULE;
  protected readonly keys = SENSITIVE;
  protected readonly pay = PU_PAY_PERMISSION;
  protected readonly releaseKey = PURCHASING_SENSITIVE.releaseHold;
  protected readonly debitNoteRoute = PU_TYPES.debitNote.route;
  private readonly confirm = inject(ConfirmService);

  protected readonly releasing = signal(false);
  protected readonly releasingBusy = signal(false);
  protected readonly releaseError = signal<string | null>(null);
  protected readonly releaseForm = inject(FormBuilder).nonNullable.group({ reason: ['', [Validators.required, Validators.maxLength(500)]] });
  private readonly orders = signal<ReadonlyMap<string, OrderDto>>(new Map());
  private readonly receipts = signal<ReadonlyMap<string, ReceiptDto>>(new Map());

  protected readonly form = inject(FormBuilder).nonNullable.group({
    vendorId: [null as string | null, Validators.required],
    vendorInvoiceNumber: ['', [Validators.required, Validators.maxLength(60)]],
    vendorInvoiceDate: [todayIso(), Validators.required],
    documentDate: [todayIso(), Validators.required],
    dueDate: [null as string | null],
    branchId: ['', Validators.required],
    currencyCode: [null as string | null],
    exchangeRate: [null as number | null],
    pricesIncludeTax: [false],
    reference: ['', Validators.maxLength(100)],
    description: ['', Validators.maxLength(500)],
    notes: ['', Validators.maxLength(2000)],
    lines: new FormArray<BillLineForm>([billLineForm()]),
  });

  protected readonly companyId = computed(() => this.doc()?.companyId ?? this.context.company()?.id ?? null);
  protected readonly currency = computed(() => {
    this.tick();
    return this.form.controls.currencyCode.value ?? this.baseCurrency();
  });
  protected readonly branchOptions = computed<SelectOption<string>[]>(() => this.context.activeBranches().map((b) => ({ value: b.id, label: this.i18n.name(b), icon: 'map-marker' })));
  protected readonly lineContext = computed(() => {
    this.tick();
    return { companyId: this.companyId(), branchId: this.form.controls.branchId.value, currency: this.currency(), date: this.form.controls.documentDate.value, country: this.company()?.country ?? null };
  });
  protected readonly hasLinkedLines = computed(() => {
    this.tick();
    return this.form.controls.lines.controls.some(linked);
  });
  protected readonly posted = computed(() => this.status() === 'Posted' && !this.doc()?.reversalOfId);
  protected readonly onHold = computed(() => this.doc()?.hold?.status === 'Active');
  protected readonly payment = computed(() => (this.doc() ? billPayment(this.doc()!.openItems, currencyDecimals(this.currency())) : null));
  protected readonly canPay = computed(() => this.posted() && !this.onHold() && (this.payment()?.remaining ?? 0) > 0);
  protected readonly payLink = computed(() => PU_LINKS.payBill(this.doc()?.vendorId ?? '', this.doc()?.id ?? ''));
  protected readonly match = computed(() => (this.doc() ? matchRows(this.doc()!, this.orders(), this.receipts()) : []));

  protected readonly taxes = taxPreview(
    computed(() => {
      this.tick();
      if (!this.prices()) return null;
      const v = this.form.getRawValue();
      return purchaseTaxRequest(
        { companyId: this.companyId(), branchId: v.branchId, date: v.documentDate, currencyCode: this.currency(), vendorId: v.vendorId, pricesIncludeTax: v.pricesIncludeTax },
        v.lines,
      );
    }),
  );
  protected readonly totals = computed(() => {
    this.tick();
    const doc = this.doc();
    return purchaseTotals(
      this.taxes.result(),
      this.form.getRawValue().lines,
      this.dirtyCount() > 0 || !doc ? null : doc,
      { tax: this.i18n.t('purchasing.totals.tax'), withholding: this.i18n.t('purchasing.totals.withholding') },
      this.i18n,
      currencyDecimals(this.currency()),
    );
  });

  protected readonly columns = computed<LineColumn<BillLineForm>[]>(() => {
    const decimals = currencyDecimals(this.currency());
    return [
      { field: 'kind', headerKey: 'purchasing.bill.lineKind', kind: 'custom', width: '110px', readonly: true },
      { field: 'itemId', headerKey: 'lines.item', kind: 'item', width: '200px', purpose: 'purchase', readonly: linked, mobile: 'main' },
      { field: 'description', headerKey: 'lines.description', kind: 'text' },
      ...(this.editable() || this.doc()?.lines.some((l) => l.accountId)
        ? [{ field: 'accountId', headerKey: 'purchasing.lines.expenseAccount', kind: 'account', width: '200px', readonly: (l: BillLineForm) => linked(l) || !!l.controls.itemId.value } satisfies LineColumn<BillLineForm>]
        : []),
      { field: 'unitId', headerKey: 'lines.unit', kind: 'unit', width: '112px', readonly: linked },
      { field: 'quantity', headerKey: 'lines.quantity', kind: 'quantity', width: '96px', min: 0, total: true },
      { field: 'unitPrice', headerKey: 'lines.unitPrice', kind: 'money', width: '120px', min: 0, sensitive: SENSITIVE.viewPurchasePrice },
      ...(this.editable() || this.doc()?.lines.some((l) => l.discountPercent)
        ? [{ field: 'discountPercent', headerKey: 'lines.discountPercent', kind: 'percent', width: '80px', min: 0, max: 100, suffix: '%' } satisfies LineColumn<BillLineForm>]
        : []),
      { field: 'taxCodeIds', headerKey: 'lines.tax', kind: 'tax', width: '128px' },
      {
        field: 'netAmount',
        headerKey: 'lines.net',
        kind: 'computed',
        format: 'money',
        width: '120px',
        total: true,
        sensitive: SENSITIVE.viewPurchasePrice,
        value: (line) => itemLineAmounts(line.getRawValue(), decimals).net,
      },
    ];
  });

  protected readonly moreItems = computed<MenuItem[]>(() => {
    this.i18n.locale();
    const items: MenuItem[] = [];
    if (this.session.can('pu.debitNotes.create', PURCHASING_MODULE)) {
      items.push({ label: this.i18n.t('purchasing.bill.debitNote'), icon: 'file-minus', command: () => void this.router.navigate([`${PU_TYPES.debitNote.route}/new`], { queryParams: { bill: this.doc()?.id } }) });
    }
    if (this.can('edit') && !this.onHold() && (this.payment()?.remaining ?? 0) > 0) {
      items.push({ label: this.i18n.t('purchasing.bill.applyAdvances'), icon: 'coins', command: () => void this.applyAdvances() });
    }
    return items;
  });

  protected readonly newLine = () => billLineForm();
  protected readonly isBlank = blank;
  protected readonly fillItem = (event: LineItemEvent<BillLineForm>) => {
    const c = event.line.controls;
    c.unitId.setValue(event.scan?.unitId ?? event.item.purchaseUnitId ?? event.item.baseUnitId);
    if (!c.quantity.value) c.quantity.setValue(event.scan?.quantity ?? 1);
    if (!c.description.value) c.description.setValue(this.i18n.name(event.item));
    c.accountId.setValue(null);
    c.taxCategoryId.setValue(event.item.taxCategoryId ?? null);
  };

  constructor() {
    super();
    this.init(this.form);
    // The orders and receipts behind a bill, for the three-way match (those the user may read).
    effect(() => {
      const doc = this.doc();
      if (!doc || doc.status === 'Draft') return;
      untracked(() => void this.loadSources(doc));
    });
  }

  private async loadSources(doc: BillDto): Promise<void> {
    const { orderIds, receiptIds } = sourcesOf(doc);
    const orders = await Promise.all(orderIds.map((id) => this.api.order(id).catch(() => null)));
    const receipts = await Promise.all(receiptIds.map((id) => this.api.receipt(id).catch(() => null)));
    this.orders.set(new Map(orders.filter((o): o is OrderDto => !!o).map((o) => [o.id, o])));
    this.receipts.set(new Map(receipts.filter((r): r is ReceiptDto => !!r).map((r) => [r.id, r])));
  }

  protected onVendor(vendor: PartnerLookupItem | null): void {
    if (vendor?.currencyCode && this.editable() && !this.hasLinkedLines()) this.form.controls.currencyCode.setValue(vendor.currencyCode);
  }

  protected fetch(id: string) {
    return this.api.bill(id);
  }

  protected create(body: SaveBillBody) {
    return this.api.createBill(body);
  }

  protected update(id: string, body: SaveBillBody) {
    return this.api.updateBill(id, body);
  }

  protected startNew(): void {
    this.form.reset({
      vendorId: null,
      vendorInvoiceNumber: '',
      vendorInvoiceDate: todayIso(),
      documentDate: todayIso(),
      dueDate: null,
      branchId: this.context.branch()?.id ?? '',
      currencyCode: this.baseCurrency(),
      exchangeRate: null,
      pricesIncludeTax: false,
      reference: '',
      description: '',
      notes: '',
    });
    this.form.setControl('lines', new FormArray<BillLineForm>([billLineForm()]));
  }

  protected apply(doc: BillDto): void {
    this.form.reset({
      vendorId: doc.vendorId,
      vendorInvoiceNumber: doc.vendorInvoiceNumber,
      vendorInvoiceDate: doc.vendorInvoiceDate,
      documentDate: doc.documentDate,
      dueDate: doc.dueDate,
      branchId: doc.branchId,
      currencyCode: doc.currencyCode,
      exchangeRate: doc.exchangeRate,
      pricesIncludeTax: doc.pricesIncludeTax,
      reference: doc.reference ?? '',
      description: doc.description ?? '',
      notes: doc.notes ?? '',
    });
    this.form.setControl('lines', new FormArray<BillLineForm>(doc.lines.map((l) => billLineForm(l))));
  }

  protected override check(): string | null {
    return this.form.controls.lines.controls.some((l) => !blank(l)) ? null : this.i18n.t('purchasing.doc.needLines');
  }

  protected body(): SaveBillBody {
    const v = this.form.getRawValue();
    const prices = this.prices();
    const doc = this.doc();
    return {
      documentDate: v.documentDate,
      vendorId: v.vendorId!,
      branchId: v.branchId,
      vendorInvoiceNumber: v.vendorInvoiceNumber.trim(),
      vendorInvoiceDate: v.vendorInvoiceDate,
      currencyCode: v.currencyCode,
      exchangeRate: v.exchangeRate,
      paymentTermId: doc?.paymentTermId ?? null,
      dueDate: v.dueDate,
      pricesIncludeTax: v.pricesIncludeTax,
      description: v.description.trim() || null,
      reference: v.reference.trim() || null,
      notes: v.notes.trim() || null,
      lines: this.form.controls.lines.controls
        .filter((l) => !blank(l))
        .map((l) => {
          const x = l.getRawValue();
          return {
            id: x.id,
            receiptLineId: x.receiptLineId,
            orderLineId: x.orderLineId,
            itemId: x.itemId,
            description: x.description.trim() || null,
            accountId: x.itemId || x.receiptLineId || x.orderLineId ? null : x.accountId,
            unitId: x.unitId,
            quantity: x.quantity ?? 0,
            unitPrice: prices ? x.unitPrice : null,
            discountPercent: x.discountPercent,
            taxCategoryId: x.taxCategoryId,
            taxCodeIds: x.taxCodeIds.length ? x.taxCodeIds : null,
            withholdingTaxCodeId: x.withholdingTaxCodeId,
            noWithholding: x.noWithholding,
            costCenterId: x.costCenterId,
            projectId: x.projectId,
          };
        }),
      rowVersion: doc?.rowVersion ?? null,
    };
  }

  protected openRelease(): void {
    this.releaseForm.reset({ reason: '' });
    this.releaseError.set(null);
    this.releasing.set(true);
  }

  protected async release(): Promise<void> {
    const doc = this.doc();
    if (!doc) return;
    if (this.releaseForm.invalid) {
      this.releaseForm.markAllAsTouched();
      return;
    }
    this.releasingBusy.set(true);
    this.releaseError.set(null);
    try {
      await this.api.releaseHold(doc.id, this.releaseForm.getRawValue().reason.trim());
      this.notify.success('purchasing.hold.released', { number: this.number() });
      this.releasing.set(false);
      await this.refresh();
    } catch (failure) {
      this.releaseError.set(this.errors.describe(failure));
    } finally {
      this.releasingBusy.set(false);
    }
  }

  protected async applyAdvances(): Promise<void> {
    const doc = this.doc();
    if (!doc) return;
    const ok = await this.confirm.ask({ titleKey: 'purchasing.bill.applyAdvancesTitle', messageKey: 'purchasing.bill.applyAdvancesText', params: { number: this.number() }, acceptKey: 'purchasing.bill.applyAdvances' });
    if (!ok) return;
    try {
      await this.api.applyAdvances(doc.id, { date: todayIso() });
      this.notify.success('purchasing.bill.advancesApplied');
      await this.refresh();
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
