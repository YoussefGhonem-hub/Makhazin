import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { CustomerCreditDto, EInvoiceDto, EInvoiceStatus, QuotationResponseDto, SalesDocumentDto } from '../../../core/api/api-sales.types';
import { DatePipe, MoneyPipe, NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { MkButton } from '../../../shared/ui/button';
import { Badge, type BadgeTone } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import type { IconName } from '../../../shared/ui/icon/icons.generated';
import { SALES_MODULE, SALES_SENSITIVE } from '../sales.access';
import type { CollectLink, DocumentException } from '../shared/sales-rules';

const EXCEPTION_ICONS: Record<DocumentException['kind'], IconName> = {
  credit: 'shield-alert',
  creditOverridden: 'shield',
  belowMinimum: 'exclamation-triangle',
  discount: 'badge-percent',
};

/**
 * Why a document is not ordinary (ADR 0014 §5–§6, §17): the credit limit exceeded, prices below the minimum, a discount above the role's
 * limit. While it waits, it says it waits for approval (each exception goes to its seeded rule: the Sales Manager, then the General
 * Manager after a day); once approved or posted it stays as a record of why.
 */
@Component({
  selector: 'mk-sales-exceptions',
  imports: [TranslatePipe, MoneyPipe, NumberPipe, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (exceptions().length) {
      <section class="exceptions" [class.waiting]="waiting()" role="status" [attr.aria-label]="'sales.exceptions.title' | t">
        <header>
          <mk-icon [name]="waiting() ? 'hourglass' : 'info-circle'" [size]="18" />
          <strong>{{ (waiting() ? 'sales.exceptions.waiting' : required() ? 'sales.exceptions.required' : 'sales.exceptions.title') | t }}</strong>
        </header>
        <ul>
          @for (e of exceptions(); track e.kind) {
            <li>
              <mk-icon [name]="icon(e)" [size]="16" />
              <span>
                @switch (e.kind) {
                  @case ('credit') {
                    {{ 'sales.exceptions.credit' | t }}
                    <bdi dir="ltr" class="mk-num">{{ $any(e.params['exposure']) | mkMoney: baseCurrency() }}</bdi> /
                    <bdi dir="ltr" class="mk-num">{{ $any(e.params['limit']) | mkMoney: baseCurrency() }}</bdi>
                    @if ($any(e.params['days']) > 0) {
                      · {{ 'sales.exceptions.overdueDays' | t: { count: e.params['days'] } }}
                    }
                  }
                  @case ('creditOverridden') {
                    {{ 'sales.exceptions.creditOverridden' | t }}
                  }
                  @case ('belowMinimum') {
                    {{ 'sales.exceptions.belowMinimum' | t: { count: e.params['count'] } }}
                  }
                  @case ('discount') {
                    {{ 'sales.exceptions.discount' | t }} <bdi dir="ltr">{{ $any(e.params['percent']) | mkNumber: { maximumFractionDigits: 2 } }}%</bdi>
                  }
                }
              </span>
            </li>
          }
        </ul>
      </section>
    }
  `,
  styles: `
    .exceptions { display: grid; gap: 8px; padding: 12px 16px; border-radius: var(--mk-field-radius); background: var(--mk-tertiary-container); color: var(--mk-on-tertiary-container); }
    .exceptions.waiting { background: var(--mk-attention); color: var(--mk-on-attention); }
    header { display: flex; align-items: center; gap: 8px; font: var(--mk-title-s); }
    ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px; }
    li { display: flex; align-items: start; gap: 8px; font: var(--mk-body-m); }
    li mk-icon { margin-block-start: 2px; }
  `,
})
export class SalesExceptions {
  readonly exceptions = input<DocumentException[]>([]);
  /** The document sits in Pending approval. */
  readonly waiting = input(false);
  /** A draft that must be approved before it can be posted. */
  readonly required = input(false);
  readonly baseCurrency = input('EGP');

  protected icon(e: DocumentException): IconName {
    return EXCEPTION_ICONS[e.kind];
  }
}

/**
 * The customer's credit as the order (or invoice) sees it now (ADR 0014 §6): the limit by amount and by days overdue, the exposure — open
 * balance, released orders not invoiced, this document — what is left, and what submitting will do when it is exceeded: refused (Block),
 * sent for approval (Approval), or passed with the user's permission (recorded as an override).
 */
@Component({
  selector: 'mk-sales-credit-panel',
  imports: [RouterLink, TranslatePipe, MoneyPipe, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (credit(); as c) {
      <section class="credit" [attr.data-state]="state()" [attr.aria-label]="'sales.credit.title' | t">
        <header>
          <mk-icon [name]="state() === 'ok' ? 'shield' : 'shield-alert'" [size]="18" />
          <strong>{{ 'sales.credit.title' | t }}</strong>
          <mk-badge [tone]="tone()">{{ 'sales.credit.states.' + state() | t }}</mk-badge>
          @if (profileUrl(); as url) {
            <a class="profile" [routerLink]="url">{{ 'sales.credit.profile' | t }}</a>
          }
        </header>
        <dl>
          <div><dt>{{ 'sales.credit.balance' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ c.exposure.balanceBase | mkMoney: c.exposure.baseCurrency }}</bdi></dd></div>
          <div><dt>{{ 'sales.credit.openOrders' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ c.openOrdersBase | mkMoney: c.exposure.baseCurrency }}</bdi></dd></div>
          <div><dt>{{ 'sales.credit.exposure' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ c.check.exposureBase | mkMoney: c.exposure.baseCurrency }}</bdi></dd></div>
          <div>
            <dt>{{ 'sales.credit.limit' | t }}</dt>
            <dd>
              @if (c.policy.limitBase !== null) {
                <bdi dir="ltr" class="mk-num">{{ c.policy.limitBase | mkMoney: c.exposure.baseCurrency }}</bdi>
              } @else {
                {{ 'sales.credit.noLimit' | t }}
              }
            </dd>
          </div>
          @if (c.check.availableBase !== null) {
            <div [class.over]="c.check.exceedsAmount"><dt>{{ 'sales.credit.available' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ c.check.availableBase | mkMoney: c.exposure.baseCurrency }}</bdi></dd></div>
          }
          <div [class.over]="c.check.exceedsDays">
            <dt>{{ 'sales.credit.overdue' | t }}</dt>
            <dd>
              {{ 'sales.credit.days' | t: { count: c.exposure.oldestOverdueDays } }}
              @if (c.policy.maxOverdueDays !== null) {
                / {{ 'sales.credit.days' | t: { count: c.policy.maxOverdueDays } }}
              }
            </dd>
          </div>
        </dl>
        @if (state() !== 'ok' && state() !== 'off') {
          <p class="effect"><mk-icon name="info-circle" [size]="16" />{{ 'sales.credit.effects.' + effect() | t }}</p>
        }
      </section>
    }
  `,
  styles: `
    .credit { display: grid; gap: 10px; padding: 12px 16px; border-radius: var(--mk-panel-radius, var(--mk-card-radius)); border: 1px solid var(--mk-outline-variant); background: var(--mk-surface-container-low, var(--mk-card)); }
    .credit[data-state='exceeded'] { border-color: var(--mk-error); }
    header { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font: var(--mk-title-s); }
    .profile { margin-inline-start: auto; font: var(--mk-label-l); color: var(--mk-primary); }
    dl { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px 16px; margin: 0; }
    dl div { display: grid; gap: 2px; }
    dt { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    dd { margin: 0; font: var(--mk-title-s); }
    .over dd { color: var(--mk-error); }
    .effect { display: flex; align-items: start; gap: 8px; margin: 0; font: var(--mk-body-m); }
  `,
})
export class SalesCreditPanel {
  private readonly session = inject(SessionService);

  readonly credit = input<CustomerCreditDto | null>(null);
  readonly customerId = input<string | null>(null);

  protected readonly state = computed<'off' | 'ok' | 'exceeded'>(() => {
    const c = this.credit();
    if (!c || c.policy.mode === 'None') return 'off';
    return c.check.exceedsAmount || c.check.exceedsDays ? 'exceeded' : 'ok';
  });
  protected readonly tone = computed<BadgeTone>(() => ({ off: 'neutral', ok: 'success', exceeded: 'danger' })[this.state()] as BadgeTone);
  /** What submitting does with the excess: the permission passes it; else the customer's (or company's) control decides. */
  protected readonly effect = computed(() => {
    if (this.session.can(SALES_SENSITIVE.exceedCreditLimit)) return 'override';
    return this.credit()?.policy.mode === 'Approval' ? 'approval' : 'block';
  });
  protected readonly profileUrl = computed(() => (this.customerId() && this.session.can('sa.setup.view', SALES_MODULE) ? `/sales/customers/${this.customerId()}` : null));
}

/** The customer's answer to a released quotation (ADR 0014 §7): accepted or rejected, by whom, when, with their comment, by link or by phone. */
@Component({
  selector: 'mk-quotation-answer',
  imports: [TranslatePipe, DatePipe, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (response(); as r) {
      <section class="answer" [class.accepted]="r.accepted" [attr.aria-label]="'sales.quotations.answer' | t">
        <mk-icon [name]="r.accepted ? 'check-circle' : 'times-circle'" [size]="22" />
        <div class="text">
          <strong>{{ (r.accepted ? 'sales.quotations.acceptedBy' : 'sales.quotations.rejectedBy') | t: { name: r.name } }}</strong>
          <span class="meta">
            <bdi>{{ r.respondedAt | mkDate: 'datetime' }}</bdi> · {{ (r.source === 'link' ? 'sales.quotations.byLink' : 'sales.quotations.byUser') | t }}
          </span>
          @if (r.comment) {
            <q dir="auto">{{ r.comment }}</q>
          }
        </div>
      </section>
    }
  `,
  styles: `
    .answer { display: flex; gap: 12px; align-items: start; padding: 12px 16px; border-radius: var(--mk-field-radius); background: var(--mk-danger); color: var(--mk-on-danger); }
    .answer.accepted { background: var(--mk-success); color: var(--mk-on-success); }
    .text { display: grid; gap: 4px; }
    .meta { font: var(--mk-body-s); opacity: 0.9; }
    q { font: var(--mk-body-m); font-style: italic; }
  `,
})
export class QuotationAnswer {
  readonly response = input<QuotationResponseDto | null | undefined>(null);
}

const EINVOICE_TONES: Record<EInvoiceStatus, BadgeTone> = {
  NotRequired: 'neutral',
  Pending: 'warning',
  Submitted: 'info',
  Accepted: 'success',
  Rejected: 'danger',
  Cancelled: 'neutral',
};

/** The e-invoice state of an invoice or a credit note (ADR 0014 §9): a chip, with what the authority still needs when it is not ready. */
@Component({
  selector: 'mk-einvoice-chip',
  imports: [TranslatePipe, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (status(); as s) {
      <mk-badge [tone]="tones[s]"><mk-icon name="file-check" [size]="14" />{{ 'sales.einvoice.label' | t }}: {{ 'sales.einvoice.status.' + s | t }}</mk-badge>
    }
    @if (details()?.readiness; as r) {
      @if (r.required && !r.ready && r.missing.length) {
        <span class="missing"><mk-icon name="exclamation-triangle" [size]="14" />{{ 'sales.einvoice.missing' | t: { count: r.missing.length } }}</span>
      }
    }
  `,
  styles: `
    :host { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .missing { display: inline-flex; align-items: center; gap: 4px; font: var(--mk-body-s); color: var(--mk-error); }
  `,
})
export class EInvoiceChip {
  readonly status = input<EInvoiceStatus | null | undefined>(null);
  readonly details = input<EInvoiceDto | null>(null);
  protected readonly tones = EINVOICE_TONES;
}

/**
 * What became of a posted invoice: its payable, what was paid (on the spot or collected), what credit notes took off, what is still open —
 * and the Collect action, which opens the treasury's receipt voucher already pointed at this invoice's open item.
 */
@Component({
  selector: 'mk-invoice-settlement',
  imports: [RouterLink, TranslatePipe, MoneyPipe, MkButton, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (doc(); as d) {
      @if (d.remainingAmount !== null && d.remainingAmount !== undefined) {
        <section class="settlement" [attr.aria-label]="'sales.invoices.settlement' | t">
          <dl>
            <div><dt>{{ 'sales.invoices.payable' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ d.payable | mkMoney: d.currencyCode }}</bdi></dd></div>
            <div><dt>{{ 'sales.invoices.collected' | t }}</dt><dd class="paid"><bdi dir="ltr" class="mk-num">{{ d.collectedAmount ?? 0 | mkMoney: d.currencyCode }}</bdi></dd></div>
            @if ((d.creditedAmount ?? 0) > 0) {
              <div><dt>{{ 'sales.invoices.credited' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ d.creditedAmount ?? 0 | mkMoney: d.currencyCode }}</bdi></dd></div>
            }
            <div><dt>{{ 'sales.invoices.remaining' | t }}</dt><dd class="remaining" [class.open]="d.remainingAmount > 0"><bdi dir="ltr" class="mk-num">{{ d.remainingAmount | mkMoney: d.currencyCode }}</bdi></dd></div>
          </dl>
          @if (collect(); as link) {
            <a mkButton="filled" [routerLink]="link.url" [queryParams]="link.queryParams"><mk-icon name="hand-coins" />{{ 'sales.invoices.collect' | t }}</a>
          } @else if (d.remainingAmount <= 0) {
            <span class="settled"><mk-icon name="check-circle" [size]="18" />{{ 'sales.invoices.settled' | t }}</span>
          }
        </section>
      } @else if (d.status === 'Posted' && !d.customerId) {
        <p class="walk-in"><mk-icon name="banknote" [size]="16" />{{ 'sales.invoices.walkInPaid' | t }}</p>
      }
    }
  `,
  styles: `
    .settlement { display: flex; align-items: center; flex-wrap: wrap; gap: 12px 24px; padding: 12px 16px; border-radius: var(--mk-panel-radius, var(--mk-card-radius)); border: 1px solid var(--mk-outline-variant); }
    dl { display: flex; flex-wrap: wrap; gap: 8px 24px; margin: 0; flex: 1 1 auto; }
    dl div { display: grid; gap: 2px; }
    dt { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    dd { margin: 0; font: var(--mk-title-s); }
    .paid { color: var(--mk-on-surface); }
    .remaining.open { color: var(--mk-error); }
    .settled, .walk-in { display: inline-flex; align-items: center; gap: 6px; font: var(--mk-label-l); margin: 0; }
  `,
})
export class InvoiceSettlement {
  readonly doc = input<SalesDocumentDto | null>(null);
  /** Null when the user may not collect, or nothing is left. */
  readonly collect = input<CollectLink | null>(null);
}
