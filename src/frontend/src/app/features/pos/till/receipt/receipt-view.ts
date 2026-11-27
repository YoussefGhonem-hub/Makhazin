import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { AmountPipe, DatePipe, QuantityPipe, TranslatePipe } from '../../../../core/i18n/pipes';
import { I18n } from '../../../../core/i18n/i18n.service';
import { QrCode } from '../../../../shared/ui/qr-code';
import { TillContext } from '../state/till-context';
import type { TillReceiptRecord } from './receipt-record';
import { zatcaQrOf } from './zatca';

/** The bilingual title of the receipt (ADR 0015 §6 "Receipt print"; the server's print model words them the same). */
export function receiptTitle(country: string | null | undefined, kind: 'Sale' | 'Return', eReceipt: boolean): { ar: string; en: string } | null {
  if (country === 'SA') return kind === 'Sale' ? { ar: 'فاتورة ضريبية مبسطة', en: 'Simplified tax invoice' } : { ar: 'إشعار دائن مبسط', en: 'Simplified credit note' };
  if (country === 'EG' && eReceipt) return kind === 'Sale' ? { ar: 'إيصال بيع إلكتروني', en: 'E-receipt' } : { ar: 'إشعار مرتجع', en: 'Return receipt' };
  return null;
}

/**
 * The till's 80 mm receipt, drawn from its own copy (it prints offline): the seller (name, address, RIN or VAT number), branch, the
 * receipt number, date and time, cashier, the lines (description, quantity, unit price, discount, value, weight), the taxes per type, the
 * total, the tenders and the change, the receipt header and footer of the settings; in Egypt the e-receipt title, the POS serial, the UUID
 * and its QR (§14.8); in Saudi Arabia the simplified tax invoice with the ZATCA Phase 1 QR when the seller has a VAT number.
 */
@Component({
  selector: 'mk-till-receipt',
  imports: [TranslatePipe, AmountPipe, QuantityPipe, DatePipe, QrCode],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-till-receipt' },
  template: `
    @let r = record();
    @let cur = r.currency;
    <header class="head">
      @if (header()) {
        <p class="note" dir="auto">{{ header() }}</p>
      }
      <p class="seller" dir="auto">{{ sellerName() }}</p>
      @if (address()) {
        <p class="small" dir="auto">{{ address() }}</p>
      }
      @if (taxId(); as id) {
        <p class="small">{{ id.label | t }}: <bdi dir="ltr">{{ id.value }}</bdi></p>
      }
      @if (branch()) {
        <p class="small" dir="auto">{{ 'pos.till.receipt.branch' | t }}: {{ branch() }}</p>
      }
      @if (title(); as tt) {
        <p class="title">{{ tt.ar }}<br />{{ tt.en }}</p>
      }
    </header>

    <dl class="meta">
      <div><dt>{{ 'pos.till.receipt.number' | t }}</dt><dd><bdi dir="ltr">{{ r.number }}</bdi></dd></div>
      <div><dt>{{ 'pos.till.receipt.date' | t }}</dt><dd><bdi dir="ltr">{{ r.createdAt | mkDate: 'datetime' }}</bdi></dd></div>
      <div><dt>{{ 'pos.till.receipt.terminal' | t }}</dt><dd><bdi dir="ltr">{{ deviceCode() }}</bdi></dd></div>
      @if (posSerial()) {
        <div><dt>{{ 'pos.till.receipt.posSerial' | t }}</dt><dd><bdi dir="ltr">{{ posSerial() }}</bdi></dd></div>
      }
      <div><dt>{{ 'pos.till.receipt.cashier' | t }}</dt><dd dir="auto">{{ r.cashierName }}</dd></div>
      @if (r.customer; as c) {
        <div><dt>{{ 'pos.till.receipt.customer' | t }}</dt><dd dir="auto">{{ ctx.name(c) }}</dd></div>
        @if (c.taxNumber) {
          <div><dt>{{ 'pos.till.receipt.buyerRin' | t }}</dt><dd><bdi dir="ltr">{{ c.taxNumber }}</bdi></dd></div>
        }
      } @else if (r.buyer; as b) {
        <div><dt>{{ 'pos.till.receipt.buyer' | t }}</dt><dd dir="auto">{{ b.name }} · <bdi dir="ltr">{{ b.nationalId }}</bdi></dd></div>
      }
      @if (r.original; as o) {
        <div><dt>{{ 'pos.till.receipt.returnOf' | t }}</dt><dd><bdi dir="ltr">{{ o.number }}</bdi></dd></div>
      }
      @if (r.reason) {
        <div><dt>{{ 'pos.till.receipt.reason' | t }}</dt><dd dir="auto">{{ r.reason }}</dd></div>
      }
    </dl>

    <ol class="lines">
      @for (l of r.lines; track l.lineNo) {
        <li>
          <span class="name" dir="auto">{{ ctx.name(l) }}</span>
          <span class="calc">
            <bdi dir="ltr">{{ l.quantity | mkQty }} × {{ l.unitPrice | mkAmount: cur }}</bdi>
            <bdi dir="ltr" class="value">{{ l.total | mkAmount: cur }}</bdi>
          </span>
          @if (l.scaleWeight) {
            <span class="sub">{{ 'pos.till.receipt.weight' | t }} <bdi dir="ltr">{{ l.scaleWeight | mkQty: 3 }}</bdi></span>
          }
          @if (l.isFree) {
            <span class="sub">{{ 'pos.till.receipt.free' | t }}</span>
          } @else if (l.discount > 0) {
            <span class="sub">{{ 'pos.till.receipt.discount' | t }} <bdi dir="ltr">−{{ l.discount | mkAmount: cur }}</bdi></span>
          }
        </li>
      }
    </ol>

    <dl class="totals">
      <div><dt>{{ 'pos.till.receipt.subtotal' | t }}</dt><dd><bdi dir="ltr">{{ r.totals.gross | mkAmount: cur }}</bdi></dd></div>
      @if (r.totals.discount > 0) {
        <div><dt>{{ 'pos.till.receipt.discount' | t }}</dt><dd><bdi dir="ltr">−{{ r.totals.discount | mkAmount: cur }}</bdi></dd></div>
      }
      @for (t of r.taxes; track t.code + t.rate) {
        <div>
          <dt dir="auto">{{ taxLabel(t) }}</dt>
          <dd><bdi dir="ltr">{{ t.amount | mkAmount: cur }}</bdi></dd>
        </div>
      }
      <div class="grand"><dt>{{ 'pos.till.receipt.total' | t }}</dt><dd><bdi dir="ltr">{{ r.totals.total | mkAmount: cur }}</bdi></dd></div>
      @for (t of r.tenders; track $index) {
        <div>
          <dt dir="auto">{{ ctx.name(t) }} @if (t.reference) {<bdi dir="ltr">({{ t.reference }})</bdi>}</dt>
          <dd><bdi dir="ltr">{{ t.tendered | mkAmount: cur }}</bdi></dd>
        </div>
      }
      @if (r.totals.change > 0) {
        <div><dt>{{ 'pos.till.receipt.change' | t }}</dt><dd><bdi dir="ltr">{{ r.totals.change | mkAmount: cur }}</bdi></dd></div>
      }
      @if (r.totals.balance > 0) {
        <div><dt>{{ 'pos.till.receipt.balance' | t }}</dt><dd><bdi dir="ltr">{{ r.totals.balance | mkAmount: cur }}</bdi></dd></div>
      }
    </dl>

    @if (r.eReceipt; as e) {
      <section class="eta">
        <mk-qr-code class="qr" [value]="e.qr" [label]="'pos.till.receipt.qr' | t" />
        <p class="small">{{ 'pos.till.receipt.uuid' | t }}</p>
        <p class="uuid"><bdi dir="ltr">{{ e.uuid }}</bdi></p>
        <p class="small"><bdi dir="ltr">{{ e.issuedAt }}</bdi></p>
      </section>
    } @else if (zatca(); as payload) {
      <section class="eta">
        <mk-qr-code class="qr" [value]="payload" [label]="'pos.till.receipt.qr' | t" />
      </section>
    }
    @if (r.offline) {
      <p class="small center">{{ 'pos.till.receipt.offline' | t }}</p>
    }
    @if (footer()) {
      <p class="note" dir="auto">{{ footer() }}</p>
    }
  `,
  styles: `
    :host {
      display: block; inline-size: 100%; max-inline-size: 80mm; margin-inline: auto; padding: 12px 10px;
      background: var(--mk-surface-container-lowest); color: var(--mk-on-surface); font: var(--mk-body-m); line-height: 1.45;
    }
    p { margin: 0; }
    .head { text-align: center; display: grid; gap: 2px; padding-block-end: 8px; border-block-end: 1px dashed var(--mk-outline); }
    .seller { font: var(--mk-title-m); font-weight: 600; }
    .title { margin-block-start: 6px; font: var(--mk-title-s); font-weight: 600; }
    .small { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .center { text-align: center; }
    .note { text-align: center; font: var(--mk-body-s); white-space: pre-line; padding-block: 6px; }
    dl { margin: 0; display: grid; gap: 2px; padding-block: 8px; border-block-end: 1px dashed var(--mk-outline); }
    dl > div { display: flex; justify-content: space-between; gap: 8px; }
    dt { color: var(--mk-on-surface-variant); }
    dd { margin: 0; text-align: end; font-variant-numeric: tabular-nums; }
    .grand { font: var(--mk-title-m); font-weight: 600; padding-block: 4px; }
    .grand dt { color: inherit; }
    .lines { list-style: none; margin: 0; padding: 8px 0; display: grid; gap: 6px; border-block-end: 1px dashed var(--mk-outline); }
    .lines li { display: grid; gap: 1px; }
    .name { font-weight: 500; }
    .calc { display: flex; justify-content: space-between; gap: 8px; font-variant-numeric: tabular-nums; }
    .sub { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .eta { display: grid; justify-items: center; gap: 4px; padding-block: 10px; }
    .qr { inline-size: 36mm; block-size: 36mm; }
    .uuid { font: var(--mk-body-s); word-break: break-all; text-align: center; }
  `,
})
export class TillReceiptView {
  protected readonly ctx = inject(TillContext);
  private readonly i18n = inject(I18n);

  readonly record = input.required<TillReceiptRecord>();

  private readonly seller = computed(() => this.ctx.config()?.seller ?? null);
  private readonly eta = computed(() => (this.record().eReceipt ? (this.ctx.config()?.eReceipt ?? null) : null));
  private readonly ar = computed(() => this.i18n.locale() === 'ar');

  protected readonly sellerName = computed(() => {
    const seller = this.seller();
    const company = this.ctx.company();
    return this.eta()?.seller.companyTradeName || (seller ? this.ctx.name(seller) : this.ctx.name(company));
  });
  protected readonly address = computed(() => {
    const s = this.seller();
    return s ? [s.street, s.buildingNumber, s.district, s.city].filter((p) => !!p?.trim()).join('، ') : '';
  });
  protected readonly taxId = computed(() => {
    const rin = this.eta()?.seller.rin;
    if (rin) return { label: 'pos.till.receipt.rin', value: rin };
    const vat = this.seller()?.vatNumber;
    return vat ? { label: this.ctx.company()?.country === 'SA' ? 'pos.till.receipt.vat' : 'pos.till.receipt.rin', value: vat } : null;
  });
  protected readonly branch = computed(() => {
    const s = this.seller();
    if (!s) return '';
    const name = this.ar() ? s.branchNameAr || s.branchNameEn : s.branchNameEn || s.branchNameAr;
    const code = this.eta()?.seller.branchCode ?? s.branchCode;
    return [name, code].filter(Boolean).join(' · ');
  });
  protected readonly title = computed(() => receiptTitle(this.ctx.company()?.country, this.record().kind, !!this.record().eReceipt));
  protected readonly deviceCode = computed(() => this.ctx.deviceRecord()?.code ?? this.ctx.terminal()?.code ?? '');
  protected readonly posSerial = computed(() => (this.record().eReceipt ? (this.eta()?.seller.deviceSerialNumber ?? this.ctx.deviceRecord()?.etaSerial ?? '') : ''));
  protected readonly header = computed(() => this.receiptText('header'));
  protected readonly footer = computed(() => this.receiptText('footer'));
  /** ZATCA Phase 1 (seller name, VAT number, time, total, VAT) for a Saudi seller with a VAT number. */
  protected readonly zatca = computed(() => {
    const seller = this.seller();
    const r = this.record();
    if (this.ctx.company()?.country !== 'SA' || !seller?.vatNumber) return null;
    try {
      return zatcaQrOf(seller.nameAr || seller.nameEn, seller.vatNumber, r.createdAt, r.totals.total, r.totals.tax);
    } catch {
      return null;
    }
  });

  /** A tax as printed: its name, with its rate unless the name says it. */
  protected taxLabel(t: { nameAr: string; nameEn: string; rate: number }): string {
    const name = this.ctx.name(t);
    return name.includes('%') ? name : `${name} ${t.rate}%`;
  }

  private receiptText(part: 'header' | 'footer'): string {
    const receipt = this.ctx.config()?.settings?.receipt;
    if (!receipt) return '';
    const ar = part === 'header' ? receipt.headerAr : receipt.footerAr;
    const en = part === 'header' ? receipt.headerEn : receipt.footerEn;
    return (this.ar() ? ar || en : en || ar) ?? '';
  }
}
