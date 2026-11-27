import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import type { ShiftTotals } from '../../../../core/api/api-pos.types';
import { AmountPipe, DatePipe, TranslatePipe } from '../../../../core/i18n/pipes';
import { TillContext } from '../state/till-context';
import type { TillShiftRecord } from './shift-record';

/**
 * A shift's X (open) or Z (closed) report on the 80 mm roll (ADR 0015 §4): counts and totals of sales and returns, each tender (float,
 * sales, refunds, cash in and out, expected, counted, variance), the taxes, voided lines and receipts, the overrides.
 */
@Component({
  selector: 'mk-till-shift-report',
  imports: [TranslatePipe, AmountPipe, DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-till-shift-report' },
  template: `
    @let t = totals();
    @let cur = ctx.currency();
    <header class="head">
      <p class="title">{{ (final() ? 'pos.till.report.z' : 'pos.till.report.x') | t }}</p>
      <p><bdi dir="ltr">{{ shift().number }}</bdi> · <span dir="auto">{{ shift().cashierName }}</span></p>
      <p class="small">{{ 'pos.till.report.openedAt' | t }} <bdi dir="ltr">{{ shift().openedAt | mkDate: 'datetime' }}</bdi></p>
      @if (shift().close; as c) {
        <p class="small">{{ 'pos.till.report.closedAt' | t }} <bdi dir="ltr">{{ c.at | mkDate: 'datetime' }}</bdi></p>
      }
      @if (local()) {
        <p class="small">{{ 'pos.till.report.local' | t }}</p>
      }
    </header>
    <dl>
      <div><dt>{{ 'pos.till.report.sales' | t: { count: t.sales } }}</dt><dd><bdi dir="ltr">{{ t.salesTotal | mkAmount: cur }}</bdi></dd></div>
      <div class="sub"><dt>{{ 'pos.till.report.gross' | t }}</dt><dd><bdi dir="ltr">{{ t.grossSales | mkAmount: cur }}</bdi></dd></div>
      <div class="sub"><dt>{{ 'pos.till.report.discounts' | t }}</dt><dd><bdi dir="ltr">{{ t.discounts | mkAmount: cur }}</bdi></dd></div>
      <div class="sub"><dt>{{ 'pos.till.report.net' | t }}</dt><dd><bdi dir="ltr">{{ t.netSales | mkAmount: cur }}</bdi></dd></div>
      <div class="sub"><dt>{{ 'pos.till.report.tax' | t }}</dt><dd><bdi dir="ltr">{{ t.salesTax | mkAmount: cur }}</bdi></dd></div>
      <div><dt>{{ 'pos.till.report.returns' | t: { count: t.returns } }}</dt><dd><bdi dir="ltr">{{ t.returnsTotal | mkAmount: cur }}</bdi></dd></div>
      <div class="strong"><dt>{{ 'pos.till.report.netTotal' | t }}</dt><dd><bdi dir="ltr">{{ t.netTotal | mkAmount: cur }}</bdi></dd></div>
    </dl>
    @for (m of t.methods; track m.methodKey) {
      <dl class="method">
        <div class="strong"><dt dir="auto">{{ ctx.name(m) }}</dt><dd></dd></div>
        @if (m.kind === 'Cash') {
          <div class="sub"><dt>{{ 'pos.till.report.float' | t }}</dt><dd><bdi dir="ltr">{{ m.float | mkAmount: cur }}</bdi></dd></div>
        }
        <div class="sub"><dt>{{ 'pos.till.report.methodSales' | t }}</dt><dd><bdi dir="ltr">{{ m.sales | mkAmount: cur }}</bdi></dd></div>
        <div class="sub"><dt>{{ 'pos.till.report.refunds' | t }}</dt><dd><bdi dir="ltr">{{ m.refunds | mkAmount: cur }}</bdi></dd></div>
        @if (m.kind === 'Cash') {
          <div class="sub"><dt>{{ 'pos.till.report.cashIn' | t }}</dt><dd><bdi dir="ltr">{{ m.cashIn | mkAmount: cur }}</bdi></dd></div>
          <div class="sub"><dt>{{ 'pos.till.report.cashOut' | t }}</dt><dd><bdi dir="ltr">{{ m.cashOut | mkAmount: cur }}</bdi></dd></div>
        }
        <div><dt>{{ 'pos.till.report.expected' | t }}</dt><dd><bdi dir="ltr">{{ m.expected | mkAmount: cur }}</bdi></dd></div>
        @if (m.counted !== null) {
          <div><dt>{{ 'pos.till.report.counted' | t }}</dt><dd><bdi dir="ltr">{{ m.counted | mkAmount: cur }}</bdi></dd></div>
          <div [class.short]="(m.variance ?? 0) < 0" [class.over]="(m.variance ?? 0) > 0">
            <dt>{{ 'pos.till.report.variance' | t }}</dt><dd><bdi dir="ltr">{{ m.variance | mkAmount: cur }}</bdi></dd>
          </div>
        }
      </dl>
    }
    @if (t.taxes.length) {
      <dl>
        @for (x of t.taxes; track x.code + x.rate) {
          <div class="sub"><dt><bdi dir="ltr">{{ x.code }} {{ x.rate }}%</bdi></dt><dd><bdi dir="ltr">{{ x.netTax ?? x.salesTax - x.returnsTax | mkAmount: cur }}</bdi></dd></div>
        }
      </dl>
    }
    <dl>
      <div class="sub"><dt>{{ 'pos.till.report.voidedLines' | t: { count: t.voidedLines } }}</dt><dd><bdi dir="ltr">{{ t.voidedLinesAmount | mkAmount: cur }}</bdi></dd></div>
      <div class="sub"><dt>{{ 'pos.till.report.voidedReceipts' | t: { count: t.voidedReceipts } }}</dt><dd><bdi dir="ltr">{{ t.voidedReceiptsAmount | mkAmount: cur }}</bdi></dd></div>
      <div class="sub"><dt>{{ 'pos.till.report.overrides' | t }}</dt><dd><bdi dir="ltr">{{ t.overrides }}</bdi></dd></div>
    </dl>
  `,
  styles: `
    :host { display: block; inline-size: 100%; max-inline-size: 80mm; margin-inline: auto; padding: 12px 10px; background: var(--mk-surface-container-lowest); color: var(--mk-on-surface); font: var(--mk-body-m); }
    p { margin: 0; }
    .head { text-align: center; display: grid; gap: 2px; padding-block-end: 8px; border-block-end: 1px dashed var(--mk-outline); }
    .title { font: var(--mk-title-m); font-weight: 600; }
    .small { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    dl { margin: 0; display: grid; gap: 2px; padding-block: 8px; border-block-end: 1px dashed var(--mk-outline); }
    dl > div { display: flex; justify-content: space-between; gap: 8px; }
    dd { margin: 0; font-variant-numeric: tabular-nums; }
    .sub { color: var(--mk-on-surface-variant); padding-inline-start: 8px; }
    .strong { font-weight: 600; }
    .short dd { color: var(--mk-error); font-weight: 600; }
    .over dd { color: var(--mk-tertiary); font-weight: 600; }
  `,
})
export class TillShiftReportView {
  protected readonly ctx = inject(TillContext);
  readonly shift = input.required<TillShiftRecord>();
  readonly totals = input.required<ShiftTotals>();
  readonly final = input(false);
  /** The figures are this till's own (offline, or without `pos.shifts.view`). */
  readonly local = input(false);
}
