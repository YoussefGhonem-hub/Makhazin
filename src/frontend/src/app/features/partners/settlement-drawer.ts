import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { PartnersApi } from '../../core/api/api-partners';
import type { SettlementDetailDto } from '../../core/api/api-partners.types';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, MoneyPipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { CanDirective } from '../../core/session/can.directive';
import { perm } from '../../core/session/permission-keys';
import { MkButton } from '../../shared/ui/button';
import { todayIso } from '../../shared/ui/calendar';
import { StatusChip } from '../../shared/ui/chips';
import { MkDatePicker } from '../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../shared/ui/dialog';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { Skeleton } from '../../shared/ui/skeleton';
import { PARTNERS, PARTNERS_MODULE } from './partners.access';
import { SourceLinks } from './source-links';

/**
 * One match: the documents of both sides and what it took from each, its realized exchange difference, and
 * undoing it on a date (the items reopen; its journal entry is reversed). A cancellation's own match stays.
 */
@Component({
  selector: 'mk-settlement-drawer',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe, DatePipe, DigitsPipe, MoneyPipe, CanDirective, MkDialog, MkDialogFooter, MkButton, MkInput, MkDatePicker, Field, Icon, StatusChip, Skeleton],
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
            <mk-status-chip [tone]="d.settlement.status === 'Applied' ? 'primary' : 'outline'">{{ 'partners.settlements.status.' + d.settlement.status | t }}</mk-status-chip>
            <mk-status-chip tone="outline">{{ 'partners.settlements.kind.' + d.settlement.kind | t }}</mk-status-chip>
          </div>
          <dl class="facts">
            <div><dt>{{ 'partners.ledger.date' | t }}</dt><dd>{{ d.settlement.date | mkDate }}</dd></div>
            <div><dt>{{ 'partners.settlements.amount' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ d.settlement.amount | mkMoney: d.settlement.currencyCode }}</bdi></dd></div>
            @if (d.settlement.fxDifference) {
              <div>
                <dt>{{ (d.settlement.fxDifference > 0 ? 'partners.settlements.fxGain' : 'partners.settlements.fxLoss') | t }}</dt>
                <dd><bdi dir="ltr" class="mk-num">{{ d.settlement.fxDifference | mkMoney: base() }}</bdi></dd>
              </div>
            }
            @if (d.settlement.sourceNumber) {
              <div><dt>{{ 'partners.settlements.source' | t }}</dt><dd><bdi dir="ltr">{{ d.settlement.sourceNumber | mkDigits }}</bdi></dd></div>
            }
            @if (d.settlement.unappliedOn) {
              <div><dt>{{ 'partners.settlements.unappliedOn' | t }}</dt><dd>{{ d.settlement.unappliedOn | mkDate }}</dd></div>
            }
            @if (d.notes) {
              <div class="wide"><dt>{{ 'partners.settlements.notes' | t }}</dt><dd dir="auto">{{ d.notes }}</dd></div>
            }
            @if (d.unapplyReason) {
              <div class="wide"><dt>{{ 'partners.settlements.unapplyReason' | t }}</dt><dd dir="auto">{{ d.unapplyReason }}</dd></div>
            }
          </dl>
          <table class="lines">
            <thead>
              <tr>
                <th scope="col">{{ 'partners.ledger.document' | t }}</th>
                <th scope="col" class="num">{{ 'partners.ledger.debit' | t }}</th>
                <th scope="col" class="num">{{ 'partners.ledger.credit' | t }}</th>
              </tr>
            </thead>
            <tbody>
              @for (line of lines(); track line.entryId) {
                <tr>
                  <td>
                    <span class="muted">{{ 'partners.kinds.' + line.kind | t }}</span>
                    @if (line.route) {
                      <a [routerLink]="line.route" (click)="visible.set(false)"><bdi dir="ltr">{{ line.number ?? '—' | mkDigits }}</bdi></a>
                    } @else {
                      <bdi dir="ltr">{{ line.number ?? '—' | mkDigits }}</bdi>
                    }
                  </td>
                  <td class="num">@if (line.amount > 0) {<bdi dir="ltr" class="mk-num">{{ line.amount | mkMoney: d.settlement.currencyCode }}</bdi>}</td>
                  <td class="num">@if (line.amount < 0) {<bdi dir="ltr" class="mk-num">{{ -line.amount | mkMoney: d.settlement.currencyCode }}</bdi>}</td>
                </tr>
              }
            </tbody>
          </table>
          @if (hidden() > 0) {
            <p class="muted">{{ 'partners.settlements.otherBranches' | t: { count: hidden() } }}</p>
          }

          @if (asking()) {
            <form class="ask" [formGroup]="form" (ngSubmit)="unapply()" novalidate>
              <p class="muted">{{ 'partners.settlements.unapplyHelp' | t }}</p>
              <mk-field for="unapply-date" [label]="'partners.settlements.unapplyDate' | t" [control]="form.controls.date" required>
                <mk-date-picker inputId="unapply-date" formControlName="date" [clearable]="false" [min]="d.settlement.date" />
              </mk-field>
              <mk-field for="unapply-reason" [label]="'partners.settlements.unapplyReason' | t" [control]="form.controls.reason">
                <textarea mkInput autosize id="unapply-reason" formControlName="reason" rows="2" dir="auto"></textarea>
              </mk-field>
              @if (askError(); as message) {
                <p class="error" role="alert">{{ message }}</p>
              }
              <div class="ask-actions">
                <button type="button" mkButton="text" size="sm" (click)="asking.set(false)">{{ 'common.cancel' | t }}</button>
                <button type="submit" mkButton="danger" size="sm" [loading]="busy()">{{ 'partners.settlements.unapply' | t }}</button>
              </div>
            </form>
          }
        </div>
      } @else {
        <div class="body" aria-hidden="true">
          <mk-skeleton height="28px" width="50%" />
          <mk-skeleton height="180px" radius="12px" />
        </div>
      }
      <ng-container mkDialogFooter>
        @if (canUnapply() && !asking()) {
          <button *mkCan="perm(PARTNERS.settlements, 'cancel'); module: MODULE" type="button" mkButton="danger-text" (click)="ask()"><mk-icon name="undo" />{{ 'partners.settlements.unapply' | t }}</button>
        }
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.close' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .body { display: grid; gap: 18px; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .facts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 16px; margin: 0; }
    .facts .wide { grid-column: 1 / -1; }
    dt { font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    dd { margin: 2px 0 0; font: var(--mk-body); }
    .lines { inline-size: 100%; border-collapse: collapse; font: var(--mk-body-m); }
    th { padding: 6px 4px; font: var(--mk-label-m); color: var(--mk-on-surface-variant); text-align: start; border-block-end: 1px solid var(--mk-outline-variant); }
    td { padding: 8px 4px; border-block-end: 1px solid var(--mk-outline-variant); vertical-align: top; }
    td .muted { display: block; }
    .num { text-align: end; white-space: nowrap; }
    a { color: var(--mk-primary); }
    .muted { margin: 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .ask { display: grid; gap: 10px; padding: 14px; border: 1px solid var(--mk-outline-variant); border-radius: 12px; }
    .ask-actions { display: flex; justify-content: flex-end; gap: 8px; }
    .error { margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
    .failed { display: grid; justify-items: start; gap: 10px; color: var(--mk-error); font: var(--mk-body-m); }
    .failed p { margin: 0; }
  `,
})
export class SettlementDrawer {
  private readonly api = inject(PartnersApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  private readonly links = inject(SourceLinks);
  protected readonly PARTNERS = PARTNERS;
  protected readonly MODULE = PARTNERS_MODULE;
  protected readonly perm = perm;

  readonly visible = model(false);
  readonly settlementId = input<string | null>(null);
  readonly changed = output<void>();

  protected readonly detail = signal<SettlementDetailDto | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly asking = signal(false);
  protected readonly askError = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly form = new FormGroup({
    date: new FormControl(todayIso(), { nonNullable: true, validators: [Validators.required] }),
    reason: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(500)] }),
  });

  protected readonly title = computed(() => {
    const d = this.detail();
    return d ? this.i18n.t('partners.settlements.numbered', { number: String(d.settlement.number) }) : this.i18n.t('partners.settlements.title');
  });
  protected readonly base = computed(() => {
    const company = this.detail()?.settlement.companyId;
    return this.branches.companies().find((c) => c.id === company)?.baseCurrency ?? this.branches.company()?.baseCurrency ?? 'EGP';
  });
  protected readonly lines = computed(() => {
    const d = this.detail();
    if (!d) return [];
    return d.settlement.lines.flatMap((line) => {
      const item = d.items.find((i) => i.id === line.entryId);
      return item ? [{ entryId: line.entryId, amount: line.amount, kind: item.kind, number: item.sourceNumber, route: this.links.route(item.sourceType, item.sourceId) }] : [];
    });
  });
  /** Items of branches outside the user's scope (the match still shows its own totals). */
  protected readonly hidden = computed(() => {
    const d = this.detail();
    return d ? d.settlement.lines.length - d.items.length : 0;
  });
  protected readonly canUnapply = computed(() => {
    const s = this.detail()?.settlement;
    return !!s && s.status === 'Applied' && s.kind !== 'Reversal';
  });

  constructor() {
    effect(() => {
      const id = this.settlementId();
      if (this.visible() && id) untracked(() => void this.load());
    });
    void this.links.load();
  }

  protected async load(): Promise<void> {
    const id = this.settlementId();
    if (!id) return;
    if (this.detail()?.settlement.id !== id) this.detail.set(null);
    this.error.set(null);
    this.asking.set(false);
    try {
      this.detail.set(await this.api.settlement(id));
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    }
  }

  protected ask(): void {
    const date = this.detail()?.settlement.date ?? todayIso();
    const today = todayIso();
    this.form.reset({ date: date > today ? date : today, reason: '' });
    this.askError.set(null);
    this.asking.set(true);
  }

  protected async unapply(): Promise<void> {
    const s = this.detail()?.settlement;
    if (!s || this.busy()) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    this.busy.set(true);
    this.askError.set(null);
    try {
      await this.api.unapply(s.id, v.date, v.reason.trim() || null);
      this.notify.success('partners.settlements.unapplied', { number: s.number });
      this.changed.emit();
      await this.load();
    } catch (failure) {
      if (!applyServerErrors(this.form, failure)) this.askError.set(this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }
}
