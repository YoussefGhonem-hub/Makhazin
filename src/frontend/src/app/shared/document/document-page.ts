import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { I18n } from '../../core/i18n/i18n.service';
import { DigitsPipe, MoneyPipe, TranslatePipe } from '../../core/i18n/pipes';
import { LayoutService } from '../../core/theme/layout.service';
import { LIFECYCLE_TONES, StatusChip } from '../ui/chips';
import { Icon } from '../ui/icon/icon';
import { MK_TABS } from '../ui/tabs';
import { TicketCard } from '../ui/ticket-card';

/** ADR 0003: Draft → Pending approval → Approved → Posted (Cancelled is shown by the chip). */
export const LIFECYCLE = ['Draft', 'PendingApproval', 'Approved', 'Posted'] as const;
export type LifecycleStatus = (typeof LIFECYCLE)[number] | 'Cancelled';

/** The lifecycle stepper of a document's title row; it mirrors in Arabic with the layout. */
@Component({
  selector: 'mk-lifecycle-stepper',
  imports: [TranslatePipe, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ol [attr.aria-label]="'document.lifecycle' | t">
      @for (step of steps(); track step; let i = $index) {
        <li [class.done]="i < index()" [class.current]="i === index()" [attr.aria-current]="i === index() ? 'step' : null">
          <span class="dot">
            @if (i < index()) {
              <mk-icon name="check" [size]="12" />
            }
          </span>
          <span class="label">{{ 'document.status.' + step | t }}</span>
        </li>
      }
    </ol>
  `,
  styles: `
    ol { display: flex; align-items: center; gap: 0; margin: 0; padding: 0; list-style: none; flex-wrap: wrap; }
    li { display: flex; align-items: center; gap: 6px; color: var(--mk-on-surface-variant); font: var(--mk-label-m); }
    li + li::before {
      content: '';
      inline-size: 24px;
      block-size: 2px;
      margin-inline: 8px;
      border-radius: 1px;
      background: var(--mk-outline-variant);
    }
    li.done + li::before, li.current::before { background: var(--mk-primary); }
    .dot {
      display: grid;
      place-items: center;
      inline-size: 18px;
      block-size: 18px;
      border-radius: 50%;
      border: 2px solid var(--mk-outline);
      color: var(--mk-on-primary);
    }
    li.done .dot { background: var(--mk-primary); border-color: var(--mk-primary); }
    li.current .dot { border-color: var(--mk-primary); box-shadow: inset 0 0 0 3px var(--mk-canvas, var(--mk-surface)), inset 0 0 0 9px var(--mk-primary); }
    li.current, li.done { color: var(--mk-on-surface); }
    li.current .label { font-weight: 700; }
  `,
})
export class LifecycleStepper {
  readonly status = input.required<LifecycleStatus>();
  /** Types without an approval step go Draft → Posted. */
  readonly approval = input(true);
  protected readonly steps = computed<readonly string[]>(() => (this.approval() ? LIFECYCLE : LIFECYCLE.filter((s) => s !== 'PendingApproval' && s !== 'Approved')));
  protected readonly index = computed(() => this.steps().indexOf(this.status()));
}

export interface TotalLine {
  labelKey: string;
  amount: number;
}

/** The totals of a document as the pine hero ticket (DESIGN §10.2): lines above, grand total in the stub. */
@Component({
  selector: 'mk-totals-ticket',
  imports: [TicketCard, TranslatePipe, MoneyPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-ticket-card pine>
      <dl class="lines">
        @for (line of lines(); track line.labelKey) {
          <div class="line">
            <dt>{{ line.labelKey | t }}</dt>
            <dd><bdi dir="ltr" class="mk-num">{{ line.amount | mkMoney: currency() }}</bdi></dd>
          </div>
        }
      </dl>
      <div mkStub class="grand">
        <span class="grand-label">{{ 'document.grandTotal' | t }}</span>
        <bdi dir="ltr" class="grand-value mk-num">{{ total() | mkMoney: currency() }}</bdi>
      </div>
    </mk-ticket-card>
  `,
  styles: `
    :host { display: block; }
    .lines { display: grid; gap: 8px; margin: 0; }
    .line { display: flex; justify-content: space-between; gap: 12px; font: var(--mk-body-m); }
    dt { opacity: 0.85; }
    dd { margin: 0; }
    .grand { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
    .grand-label { font: var(--mk-title-s); }
    .grand-value { font: var(--mk-headline-s); }
  `,
})
export class TotalsTicket {
  readonly lines = input<TotalLine[]>([]);
  readonly total = input.required<number>();
  readonly currency = input('EGP');
}

/**
 * The document page (DESIGN §10.2), used by invoices, orders, receipts and vouchers:
 * - title row: the number (headline S, LTR), the status chip and the lifecycle stepper;
 * - the smart buttons row (`[mkSmartButtons]`), outlined chips with counts;
 * - body: header fields card (`[mkDocHeader]`), the lines (`[mkDocLines]`) and the totals ticket
 *   (`[mkDocTotals]`);
 * - chatter (`[mkChatter]`): a panel on the end side on desktop, a tab on phones;
 * - `[mkDocBelow]`: more sections under the totals (approval history, custom fields).
 * Actions (`[mkDocActions]`) change with the status; a posted document is read-only.
 */
@Component({
  selector: 'mk-document-page',
  imports: [StatusChip, LifecycleStepper, TranslatePipe, DigitsPipe, MK_TABS],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="title-row mk-enter">
      <h1 class="number"><bdi dir="ltr">{{ number() | mkDigits }}</bdi></h1>
      <mk-status-chip [tone]="tone()">{{ 'document.status.' + status() | t }}</mk-status-chip>
      @if (status() !== 'Cancelled') {
        <mk-lifecycle-stepper class="stepper" [status]="status()" [approval]="approval()" />
      }
      <div class="actions"><ng-content select="[mkDocActions]" /></div>
    </header>
    <div class="smart mk-enter"><ng-content select="[mkSmartButtons]" /></div>

    @if (layout.phone()) {
      <mk-tabs [value]="tab()" (valueChange)="tab.set($any($event))">
        <mk-tab-list [ariaLabel]="'document.sections' | t">
          <mk-tab value="document" controls="mk-doc-main">{{ 'document.tabDocument' | t }}</mk-tab>
          <mk-tab value="activity" controls="mk-doc-activity">{{ 'document.activity' | t }}</mk-tab>
        </mk-tab-list>
      </mk-tabs>
    }
    <div class="split mk-enter" [class.phone]="layout.phone()">
      <div class="main" id="mk-doc-main" [attr.role]="layout.phone() ? 'tabpanel' : null" [hidden]="layout.phone() && tab() !== 'document'">
        <ng-content select="[mkDocHeader]" />
        <ng-content select="[mkDocLines]" />
        <div class="totals"><ng-content select="[mkDocTotals]" /></div>
        <ng-content select="[mkDocBelow]" />
      </div>
      <aside class="chatter" id="mk-doc-activity" [class.mk-panel]="!layout.phone()" [hidden]="layout.phone() && tab() !== 'activity'">
        <ng-content select="[mkChatter]" />
      </aside>
    </div>
  `,
  styles: `
    :host { display: grid; gap: 16px; padding: 20px 24px 32px; }
    :host-context([data-layout='phone']) { padding: 12px 16px 24px; }
    .title-row { display: flex; align-items: center; flex-wrap: wrap; gap: 12px 16px; }
    .number { font: var(--mk-headline-s); }
    .stepper { flex: 1 1 auto; }
    .actions { display: flex; gap: 8px; flex-wrap: wrap; margin-inline-start: auto; }
    .smart { display: flex; gap: 8px; flex-wrap: wrap; }
    .smart:empty { display: none; }
    .split { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 20px; align-items: start; }
    .split.phone { grid-template-columns: minmax(0, 1fr); }
    [hidden] { display: none !important; }
    .main { display: grid; gap: 16px; min-inline-size: 0; }
    .totals { display: grid; justify-items: end; }
    .totals > * { inline-size: min(360px, 100%); }
    .chatter { display: grid; gap: 20px; align-content: start; min-inline-size: 0; }
    .chatter.mk-panel { padding: 16px; border-radius: var(--mk-panel-radius, var(--mk-card-radius)); }
    @media (max-width: 1279px) { .split:not(.phone) { grid-template-columns: minmax(0, 1fr) 280px; } }
  `,
})
export class DocumentPage {
  protected readonly layout = inject(LayoutService);
  private readonly i18n = inject(I18n);

  readonly number = input.required<string>();
  readonly status = input.required<LifecycleStatus>();
  /** Whether the type has an approval step (shown in the stepper). */
  readonly approval = input(true);

  protected readonly tab = signal<'document' | 'activity'>('document');
  protected readonly tone = computed(() => LIFECYCLE_TONES[this.status()] ?? 'outline');
}
