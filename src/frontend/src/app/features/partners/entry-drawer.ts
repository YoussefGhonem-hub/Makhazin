import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { PartnersApi } from '../../core/api/api-partners';
import type { LedgerEntryDetailDto, PartnerItemInfo, PaymentHoldDto, SettlementInfo } from '../../core/api/api-partners.types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, MoneyPipe, RatePipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { CanDirective } from '../../core/session/can.directive';
import { perm } from '../../core/session/permission-keys';
import { MkButton } from '../../shared/ui/button';
import { todayIso } from '../../shared/ui/calendar';
import { Badge, StatusChip } from '../../shared/ui/chips';
import { MkDialog, MkDialogFooter } from '../../shared/ui/dialog';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { Skeleton } from '../../shared/ui/skeleton';
import { daysOverdue, isDue } from './partner-model';
import { PARTNERS, PARTNERS_MODULE } from './partners.access';
import { SourceLinks } from './source-links';

/**
 * One open item of a customer or a vendor: its document, amounts and due date, what settled it (and the
 * documents on the other side), and its payment holds — placed with a reason, released with a reason. A hold
 * of the document itself (the purchasing three-way match) is released on the document.
 */
@Component({
  selector: 'mk-entry-drawer',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe, DatePipe, DigitsPipe, MoneyPipe, RatePipe, CanDirective, MkDialog, MkDialogFooter, MkButton, MkInput, Field, Icon, Badge, StatusChip, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog kind="drawer" [(visible)]="visible" [header]="title()" width="30rem">
      @if (error(); as message) {
        <div class="failed" role="alert">
          <p>{{ message }}</p>
          <button type="button" mkButton="outlined" size="sm" (click)="load()">{{ 'common.retry' | t }}</button>
        </div>
      } @else if (detail(); as d) {
        <div class="body">
          <div class="chips">
            <mk-badge>{{ 'partners.kinds.' + d.item.kind | t }}</mk-badge>
            <mk-badge [tone]="d.item.isOpen ? 'info' : 'success'">{{ (d.item.isOpen ? 'partners.ledger.open' : 'partners.ledger.closed') | t }}</mk-badge>
            @if (d.item.onHold) {
              <mk-badge tone="danger">{{ 'partners.holds.onHold' | t }}</mk-badge>
            }
            @if (overdue(); as days) {
              <mk-badge tone="warning">{{ 'partners.ledger.overdueDays' | t: { count: days } }}</mk-badge>
            }
          </div>
          <dl class="facts">
            <div>
              <dt>{{ 'partners.ledger.document' | t }}</dt>
              <dd>
                @if (sourceRoute(d.item); as route) {
                  <a [routerLink]="route" (click)="visible.set(false)"><bdi dir="ltr">{{ d.item.sourceNumber ?? '—' | mkDigits }}</bdi></a>
                } @else {
                  <bdi dir="ltr">{{ d.item.sourceNumber ?? '—' | mkDigits }}</bdi>
                }
                <span class="muted">{{ links.name(d.item.sourceType) }}</span>
              </dd>
            </div>
            <div><dt>{{ 'partners.ledger.date' | t }}</dt><dd>{{ d.item.date | mkDate }}</dd></div>
            @if (d.item.documentDate !== d.item.date) {
              <div><dt>{{ 'partners.ledger.documentDate' | t }}</dt><dd>{{ d.item.documentDate | mkDate }}</dd></div>
            }
            <div><dt>{{ 'partners.ledger.dueDate' | t }}</dt><dd>{{ d.item.dueDate | mkDate }}</dd></div>
            <div><dt>{{ 'partners.ledger.amount' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ d.item.amount | mkMoney: d.item.currencyCode }}</bdi></dd></div>
            <div class="strong"><dt>{{ 'partners.ledger.remaining' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ d.item.remaining | mkMoney: d.item.currencyCode }}</bdi></dd></div>
            @if (base() && d.item.currencyCode !== base()) {
              <div><dt>{{ 'partners.ledger.rate' | t }}</dt><dd><bdi dir="ltr">{{ d.item.exchangeRate | mkRate }}</bdi></dd></div>
              <div><dt>{{ 'partners.ledger.remainingBase' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ d.item.remainingBase | mkMoney: base()! }}</bdi></dd></div>
            }
            @if (d.item.description) {
              <div class="wide"><dt>{{ 'partners.ledger.description' | t }}</dt><dd dir="auto">{{ d.item.description }}</dd></div>
            }
          </dl>

          <section aria-labelledby="entry-settlements">
            <h3 id="entry-settlements">{{ 'partners.ledger.settledBy' | t }}</h3>
            @for (s of d.settlements; track s.id) {
              <div class="settlement" [class.off]="s.status === 'Unapplied'">
                <div class="line">
                  <span>{{ 'partners.settlements.numbered' | t: { number: (s.number | mkDigits) } }}</span>
                  <span class="muted">{{ s.date | mkDate }}</span>
                  <mk-status-chip [tone]="s.status === 'Applied' ? 'primary' : 'outline'">{{ 'partners.settlements.status.' + s.status | t }}</mk-status-chip>
                </div>
                <ul>
                  @for (other of others(s); track other.entryId) {
                    <li>
                      <span>{{ 'partners.kinds.' + other.kind | t }} <bdi dir="ltr">{{ other.number ?? '—' | mkDigits }}</bdi></span>
                      <bdi dir="ltr" class="mk-num">{{ other.amount | mkMoney: s.currencyCode }}</bdi>
                    </li>
                  }
                </ul>
              </div>
            } @empty {
              <p class="muted">{{ 'partners.ledger.notSettled' | t }}</p>
            }
          </section>

          <section aria-labelledby="entry-holds">
            <h3 id="entry-holds">{{ 'partners.holds.title' | t }}</h3>
            <p class="muted">{{ 'partners.holds.help' | t }}</p>
            @for (h of d.holds; track h.id) {
              <div class="hold" [class.off]="!!h.releasedAt">
                <div class="line">
                  <mk-icon [name]="h.releasedAt ? 'lock-open' : 'lock'" [size]="16" />
                  <span dir="auto">{{ h.reason }}</span>
                </div>
                <p class="muted">
                  {{ (h.isManual ? 'partners.holds.placedBy' : 'partners.holds.placedByDocument') | t: { name: h.placedByName ?? '—', date: (h.placedAt | mkDate: 'datetime') } }}
                </p>
                @if (h.releasedAt) {
                  <p class="muted">{{ 'partners.holds.releasedBy' | t: { name: h.releasedByName ?? '—', date: (h.releasedAt | mkDate: 'datetime'), reason: h.releaseReason ?? '' } }}</p>
                } @else if (!h.isManual) {
                  <p class="muted">{{ 'partners.holds.releaseOnDocument' | t }}</p>
                }
              </div>
            }
            @if (asking()) {
              <form class="ask" id="hold-form" [formGroup]="form" (ngSubmit)="confirm()" novalidate>
                <mk-field for="hold-reason" [label]="(asking() === 'hold' ? 'partners.holds.reason' : 'partners.holds.releaseReason') | t" [control]="form.controls.reason" required>
                  <textarea mkInput autosize id="hold-reason" formControlName="reason" rows="2" dir="auto"></textarea>
                </mk-field>
                @if (askError(); as message) {
                  <p class="error" role="alert">{{ message }}</p>
                }
                <div class="ask-actions">
                  <button type="button" mkButton="text" size="sm" (click)="asking.set(null)">{{ 'common.cancel' | t }}</button>
                  <button type="submit" [mkButton]="asking() === 'hold' ? 'danger' : 'filled'" size="sm" [loading]="busy()">{{ (asking() === 'hold' ? 'partners.holds.place' : 'partners.holds.release') | t }}</button>
                </div>
              </form>
            } @else {
              <div class="ask-actions start">
                @if (manualHold()) {
                  <button *mkCan="perm(PARTNERS.settlements, 'cancel'); module: MODULE" type="button" mkButton="tonal" size="sm" (click)="ask('release')"><mk-icon name="lock-open" />{{ 'partners.holds.release' | t }}</button>
                } @else if (d.item.isOpen) {
                  <button *mkCan="perm(PARTNERS.settlements, 'create'); module: MODULE" type="button" mkButton="outlined" size="sm" (click)="ask('hold')"><mk-icon name="lock" />{{ 'partners.holds.place' | t }}</button>
                }
              </div>
            }
          </section>
        </div>
      } @else {
        <div class="body" aria-hidden="true">
          <mk-skeleton height="28px" width="60%" />
          <mk-skeleton height="160px" radius="12px" />
          <mk-skeleton height="120px" radius="12px" />
        </div>
      }
      <ng-container mkDialogFooter>
        @if (canSettle()) {
          <button *mkCan="perm(PARTNERS.settlements, 'create'); module: MODULE" type="button" mkButton="tonal" [loading]="applying()" (click)="settleOldest()">{{ 'partners.matching.settleOldest' | t }}</button>
        }
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.close' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .body { display: grid; gap: 20px; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .facts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 16px; margin: 0; }
    .facts .wide { grid-column: 1 / -1; }
    dt { font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    dd { margin: 2px 0 0; font: var(--mk-body); }
    dd .muted { display: block; }
    .strong dd { font: var(--mk-title-m); }
    a { color: var(--mk-primary); }
    h3 { margin: 0 0 6px; font: var(--mk-title-s); }
    .muted { margin: 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .settlement, .hold { display: grid; gap: 6px; padding: 10px 12px; border: 1px solid var(--mk-outline-variant); border-radius: 12px; }
    .settlement + .settlement, .hold + .hold { margin-block-start: 8px; }
    .off { opacity: 0.75; }
    .line { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font: var(--mk-body-m); }
    .line mk-status-chip { margin-inline-start: auto; }
    ul { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; font: var(--mk-body-m); }
    li { display: flex; justify-content: space-between; gap: 12px; }
    section > .muted { margin-block-end: 8px; }
    .ask { display: grid; gap: 10px; margin-block-start: 10px; }
    .ask-actions { display: flex; justify-content: flex-end; gap: 8px; }
    .ask-actions.start { justify-content: flex-start; margin-block-start: 10px; }
    .error { margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
    .failed { display: grid; justify-items: start; gap: 10px; color: var(--mk-error); font: var(--mk-body-m); }
    .failed p { margin: 0; }
  `,
})
export class EntryDrawer {
  private readonly api = inject(PartnersApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  protected readonly links = inject(SourceLinks);
  protected readonly PARTNERS = PARTNERS;
  protected readonly MODULE = PARTNERS_MODULE;
  protected readonly perm = perm;

  readonly visible = model(false);
  readonly entryId = input<string | null>(null);
  /** A hold was placed or released, or the item was settled. */
  readonly changed = output<void>();

  protected readonly detail = signal<LedgerEntryDetailDto | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly asking = signal<'hold' | 'release' | null>(null);
  protected readonly askError = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly applying = signal(false);
  protected readonly form = new FormGroup({ reason: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(500)] }) });

  protected readonly base = computed(() => {
    const company = this.detail()?.item.companyId;
    return this.branches.companies().find((c) => c.id === company)?.baseCurrency ?? null;
  });
  protected readonly title = computed(() => {
    const item = this.detail()?.item;
    return item ? `${this.i18n.t('partners.kinds.' + item.kind)} ${item.sourceNumber ?? ''}`.trim() : this.i18n.t('partners.ledger.item');
  });
  protected readonly overdue = computed(() => {
    const item = this.detail()?.item;
    return item && item.isOpen && isDue(item.role, item) ? daysOverdue(item.dueDate, todayIso()) : 0;
  });
  protected readonly manualHold = computed(() => this.detail()?.holds.some((h: PaymentHoldDto) => h.isManual && !h.releasedAt) ?? false);
  protected readonly canSettle = computed(() => {
    const item = this.detail()?.item;
    return !!item && item.isOpen && !item.onHold;
  });

  constructor() {
    effect(() => {
      const id = this.entryId();
      if (this.visible() && id) untracked(() => void this.load());
    });
    void this.links.load();
  }

  protected async load(): Promise<void> {
    const id = this.entryId();
    if (!id) return;
    if (this.detail()?.item.id !== id) this.detail.set(null);
    this.error.set(null);
    this.asking.set(null);
    try {
      this.detail.set(await this.api.ledgerEntry(id));
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    }
  }

  protected sourceRoute(item: PartnerItemInfo): string | null {
    return this.links.route(item.sourceType, item.sourceId);
  }

  /** The other items of a settlement (the invoices a receipt paid), with what it took from each. */
  protected others(settlement: SettlementInfo): { entryId: string; kind: string; number: string | null; amount: number }[] {
    const detail = this.detail();
    if (!detail) return [];
    return settlement.lines
      .filter((l) => l.entryId !== detail.item.id)
      .map((l) => {
        const item = detail.relatedItems.find((i) => i.id === l.entryId);
        return { entryId: l.entryId, kind: item?.kind ?? 'Other', number: item?.sourceNumber ?? null, amount: Math.abs(l.amount) };
      });
  }

  protected ask(what: 'hold' | 'release'): void {
    this.form.reset({ reason: '' });
    this.askError.set(null);
    this.asking.set(what);
    setTimeout(() => document.getElementById('hold-reason')?.focus());
  }

  protected async confirm(): Promise<void> {
    const item = this.detail()?.item;
    const what = this.asking();
    if (!item || !what || this.busy()) return;
    const reason = this.form.controls.reason.value.trim();
    if (!reason) {
      this.form.markAllAsTouched();
      this.form.controls.reason.setErrors({ required: true });
      return;
    }
    this.busy.set(true);
    this.askError.set(null);
    try {
      if (what === 'hold') await this.api.hold(item.id, reason);
      else await this.api.releaseHold(item.id, reason);
      this.notify.success(what === 'hold' ? 'partners.holds.placed' : 'partners.holds.released', { number: item.sourceNumber ?? '' });
      this.asking.set(null);
      this.changed.emit();
      await this.load();
    } catch (failure) {
      this.askError.set(this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }

  /** Applies the item to the opposite open items, oldest due first. */
  protected async settleOldest(): Promise<void> {
    const item = this.detail()?.item;
    if (!item || this.applying()) return;
    this.applying.set(true);
    try {
      const today = todayIso();
      const settlement = await this.api.autoApply(item.id, item.date > today ? item.date : today);
      if (settlement) this.notify.success('partners.matching.done', { number: settlement.number });
      else this.notify.info('partners.matching.nothing');
      if (settlement) this.changed.emit();
      await this.load();
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.applying.set(false);
    }
  }
}
