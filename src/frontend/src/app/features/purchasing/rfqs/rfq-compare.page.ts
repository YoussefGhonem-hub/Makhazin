import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AwardedOrder, PurchasingApi } from '../../../core/api/api-purchasing';
import type { AwardBody, ComparisonLineDto, ComparisonVendorDto, RfqComparisonDto, RfqDto } from '../../../core/api/api-purchasing.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, DatePipe, DigitsPipe, NumberPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { PageService } from '../../../core/layout/page.service';
import { SessionService } from '../../../core/session/session.service';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { displayNumber } from '../../../shared/document/lifecycle';
import { SensitiveDirective } from '../../../shared/security/sensitive';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { Page } from '../../../shared/ui/page';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import { PU_TYPES, PURCHASING_MODULE } from '../purchasing.access';
import { PuNames } from '../shared/pu-names';
import { todayIso } from '../shared/pu-document';
import { VENDOR_TONES } from './rfq.page';
import { awardLines, defaultChoices, ordersOf, rankedQuotes } from './rfq-compare';

/**
 * The RFQ comparison (SPEC §6 step 2: "شاشة مقارنة بالسعر ومدة التوريد وشروط الدفع",
 * `/purchasing/rfqs/:id/compare`): every vendor's quote per line, scored on price in the base
 * currency at today's rate, lead time and payment terms with the company's weights (changeable
 * here), expired quotes last; the vendors ranked by their average; and the award — a whole vendor
 * or the chosen vendor per line — which makes one purchase order draft per vendor at the quoted
 * prices in the quote's currency.
 */
@Component({
  selector: 'mk-pu-rfq-compare-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    AmountPipe,
    DatePipe,
    DigitsPipe,
    NumberPipe,
    QuantityPipe,
    SensitiveDirective,
    MkButton,
    Badge,
    MkDatePicker,
    MkNumberInput,
    Field,
    Icon,
    Page,
    Skeleton,
    StateSwitcher,
    StateTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()" [subtitle]="'purchasing.compare.hint' | t" width="wide">
      @if (rfq(); as r) {
        <a mkActions mkButton="outlined" [routerLink]="['/purchasing/rfqs', r.id]"><mk-icon name="file-search" />{{ 'purchasing.compare.openRfq' | t }}</a>
      }
      <mk-state-switcher [state]="state()" [errorMessage]="error()" (retry)="load()">
        <ng-template mkState="loading">
          <div class="skeleton" aria-hidden="true">
            <mk-skeleton height="96px" radius="18px" />
            <mk-skeleton height="220px" radius="18px" />
          </div>
        </ng-template>
        <ng-template mkState="empty">
          <div class="empty mk-panel">
            <mk-icon name="inbox" [size]="28" />
            <p class="title">{{ 'purchasing.compare.emptyTitle' | t }}</p>
            <p>{{ 'purchasing.compare.emptyMessage' | t }}</p>
            @if (rfq(); as r) {
              <a mkButton="tonal" [routerLink]="['/purchasing/rfqs', r.id]">{{ 'purchasing.compare.openRfq' | t }}</a>
            }
          </div>
        </ng-template>
        <ng-template mkState="content">
          @if (comparison(); as c) {
            <div class="layout">
              <form class="weights mk-panel" [formGroup]="weights" [attr.aria-label]="'purchasing.compare.weights' | t" (ngSubmit)="load()">
                <h2>{{ 'purchasing.compare.weights' | t }}</h2>
                <p class="help">{{ 'purchasing.compare.weightsHelp' | t }}</p>
                <div class="row">
                  <mk-field for="w-price" [label]="'purchasing.compare.price' | t">
                    <mk-number-input inputId="w-price" formControlName="price" [min]="0" [max]="100" suffix="%" />
                  </mk-field>
                  <mk-field for="w-lead" [label]="'purchasing.compare.leadTime' | t">
                    <mk-number-input inputId="w-lead" formControlName="lead" [min]="0" [max]="100" suffix="%" />
                  </mk-field>
                  <mk-field for="w-terms" [label]="'purchasing.compare.terms' | t">
                    <mk-number-input inputId="w-terms" formControlName="terms" [min]="0" [max]="100" suffix="%" />
                  </mk-field>
                  <button type="button" mkButton="text" (click)="resetWeights()">{{ 'purchasing.compare.companyWeights' | t }}</button>
                </div>
              </form>

              <section class="ranking" [attr.aria-labelledby]="'cmp-ranking'">
                <h2 id="cmp-ranking">{{ 'purchasing.compare.ranking' | t }}</h2>
                <ol class="vendors">
                  @for (v of vendors(); track v.vendorId) {
                    <li class="vendor mk-panel" [class.winner]="v.rank === 1">
                      <span class="rank" [attr.aria-label]="'purchasing.compare.rank' | t: { rank: v.rank }">
                        @if (v.rank === 1) {
                          <mk-icon name="award" [size]="20" />
                        } @else {
                          <bdi dir="ltr">{{ v.rank | mkDigits }}</bdi>
                        }
                      </span>
                      <div class="who">
                        <a class="name" [routerLink]="['/purchasing/vendors', v.vendorId]">{{ names.partner(v.vendorId) || v.vendorName }}</a>
                        <span class="meta"><bdi dir="ltr">{{ v.vendorCode }}</bdi> · {{ 'purchasing.compare.quoted' | t: { quoted: v.linesQuoted, lines: v.lines, best: v.linesBest } }}</span>
                      </div>
                      <div class="score" [attr.aria-label]="'purchasing.compare.scoreLabel' | t">
                        <span class="bar"><span class="fill" [style.inline-size.%]="v.score * 100"></span></span>
                        <bdi dir="ltr" class="mk-num">{{ v.score * 100 | mkNumber: { maximumFractionDigits: 1 } }}%</bdi>
                      </div>
                      <ng-container *mkSensitive="sensitive.viewPurchasePrice; of: v; field: 'totalBase'">
                        <bdi dir="ltr" class="total mk-num">{{ v.totalBase | mkAmount: c.baseCurrency }} {{ c.baseCurrency }}</bdi>
                      </ng-container>
                      <mk-badge [tone]="tones[v.status]">{{ 'purchasing.rfq.vendorStatus.' + v.status | t }}</mk-badge>
                      @if (canAward() && v.linesQuoted > 0 && v.status !== 'Awarded') {
                        <button type="button" mkButton="outlined" size="sm" [disabled]="awarding()" (click)="awardVendor(v)"><mk-icon name="award" />{{ 'purchasing.compare.awardAll' | t }}</button>
                      }
                    </li>
                  }
                </ol>
              </section>

              <section class="lines" [attr.aria-labelledby]="'cmp-lines'">
                <h2 id="cmp-lines">{{ 'purchasing.compare.byLine' | t }}</h2>
                @for (line of c.lines; track line.lineId) {
                  <article class="line mk-panel">
                    <header class="line-head">
                      <span class="n"><bdi dir="ltr">{{ line.lineNo | mkDigits }}</bdi></span>
                      <span class="item" dir="auto">{{ line.itemId ? names.item(line.itemId) : line.description }}</span>
                      <span class="meta">{{ 'purchasing.compare.lineQuantity' | t: { quantity: (line.quantity | mkQty), remaining: (line.remaining | mkQty) } }}</span>
                    </header>
                    @if (line.quotes.length === 0) {
                      <p class="meta">{{ 'purchasing.compare.noQuotes' | t }}</p>
                    } @else {
                      <div class="table-wrap">
                        <table class="table">
                          <thead>
                            <tr>
                              @if (canAward()) {
                                <th scope="col"><span class="mk-visually-hidden">{{ 'purchasing.compare.choose' | t }}</span></th>
                              }
                              <th scope="col">{{ 'purchasing.fields.vendor' | t }}</th>
                              @if (showPrices()) {
                                <th scope="col" class="num">{{ 'lines.unitPrice' | t }}</th>
                                <th scope="col" class="num">{{ 'purchasing.compare.inBase' | t: { currency: c.baseCurrency } }}</th>
                              }
                              <th scope="col" class="num">{{ 'purchasing.compare.leadTime' | t }}</th>
                              <th scope="col" class="num">{{ 'purchasing.compare.paymentDays' | t }}</th>
                              <th scope="col" class="num">{{ 'purchasing.rfq.reply.minQuantity' | t }}</th>
                              <th scope="col">{{ 'purchasing.rfq.reply.validUntil' | t }}</th>
                              <th scope="col" class="num">{{ 'purchasing.compare.score' | t }}</th>
                            </tr>
                          </thead>
                          <tbody>
                            @for (q of ranked(line); track q.quoteId) {
                              <tr [class.best]="q.vendorId === line.bestVendorId && !q.expired" [class.expired]="q.expired">
                                @if (canAward()) {
                                  <td>
                                    <input
                                      type="radio"
                                      class="choice"
                                      [name]="'line-' + line.lineId"
                                      [checked]="choices()[line.lineId] === q.vendorId"
                                      [disabled]="line.remaining <= 0 || q.expired"
                                      [attr.aria-label]="'purchasing.compare.chooseVendor' | t: { vendor: q.vendorName, line: line.lineNo }"
                                      (change)="choose(line, q.vendorId)"
                                    />
                                  </td>
                                }
                                <td>
                                  <span class="vendor-name">{{ names.partner(q.vendorId) || q.vendorName }}</span>
                                  @if (q.vendorId === line.bestVendorId && !q.expired) {
                                    <mk-badge tone="success">{{ 'purchasing.compare.best' | t }}</mk-badge>
                                  }
                                  @if (q.expired) {
                                    <mk-badge tone="danger">{{ 'purchasing.compare.expired' | t }}</mk-badge>
                                  }
                                  @if (q.minQuantityAboveRequested) {
                                    <mk-badge tone="warning">{{ 'purchasing.compare.minAbove' | t }}</mk-badge>
                                  }
                                  @if (q.awardedQuantity > 0) {
                                    <mk-badge tone="attention">{{ 'purchasing.compare.awarded' | t: { quantity: (q.awardedQuantity | mkQty) } }}</mk-badge>
                                  }
                                </td>
                                @if (showPrices()) {
                                  <td class="num"><bdi dir="ltr" class="mk-num">{{ q.unitPrice | mkAmount: q.currencyCode }} {{ q.currencyCode }}</bdi></td>
                                  <td class="num"><bdi dir="ltr" class="mk-num">{{ q.priceBase | mkAmount: c.baseCurrency }}</bdi></td>
                                }
                                <td class="num"><bdi dir="ltr" class="mk-num">{{ q.leadTimeDays | mkNumber }}</bdi></td>
                                <td class="num"><bdi dir="ltr" class="mk-num">{{ q.paymentDays | mkNumber }}</bdi></td>
                                <td class="num"><bdi dir="ltr" class="mk-num">{{ q.minQuantity === null ? '—' : (q.minQuantity | mkQty) }}</bdi></td>
                                <td><bdi>{{ q.validUntil ? (q.validUntil | mkDate) : '—' }}</bdi></td>
                                <td class="num">
                                  <bdi dir="ltr" class="mk-num" [attr.title]="scoreDetail(q.priceScore, q.leadTimeScore, q.termsScore)">{{ q.score * 100 | mkNumber: { maximumFractionDigits: 1 } }}%</bdi>
                                </td>
                              </tr>
                            }
                          </tbody>
                        </table>
                      </div>
                    }
                  </article>
                }
              </section>

              @if (canAward()) {
                <form class="award mk-panel" [formGroup]="awardForm" (ngSubmit)="awardChosen()" [attr.aria-label]="'purchasing.compare.award' | t">
                  <div class="award-text">
                    <h2>{{ 'purchasing.compare.award' | t }}</h2>
                    <p class="meta">{{ 'purchasing.compare.awardSummary' | t: { lines: chosen().length, orders: orders() } }}</p>
                  </div>
                  <mk-field for="aw-date" [label]="'purchasing.fields.date' | t" [control]="awardForm.controls.documentDate" required>
                    <mk-date-picker inputId="aw-date" formControlName="documentDate" [clearable]="false" />
                  </mk-field>
                  <mk-field for="aw-expected" [label]="'purchasing.fields.expectedDate' | t">
                    <mk-date-picker inputId="aw-expected" formControlName="expectedDate" />
                  </mk-field>
                  <button type="submit" mkButton="filled" [loading]="awarding()" [disabled]="chosen().length === 0"><mk-icon name="award" />{{ 'purchasing.compare.awardChosen' | t }}</button>
                </form>
              }

              @if (created().length) {
                <section class="created mk-panel" role="status">
                  <h2>{{ 'purchasing.compare.createdTitle' | t }}</h2>
                  <ul>
                    @for (o of created(); track o.id) {
                      <li><a [routerLink]="[orderRoute, o.id]"><bdi dir="ltr">{{ o.draftReference | mkDigits }}</bdi></a> · {{ names.partner(o.vendorId) }} · <bdi dir="ltr">{{ o.currencyCode }}</bdi></li>
                    }
                  </ul>
                </section>
              }
            </div>
          }
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styles: `
    :host { display: block; }
    .skeleton { display: grid; gap: 16px; }
    .layout { display: grid; gap: 16px; }
    h2 { margin: 0; font: var(--mk-title-m); }
    .help, .meta { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .weights, .award, .created, .empty { display: grid; gap: 10px; padding: 16px; border-radius: var(--mk-card-radius); }
    .empty { justify-items: center; text-align: center; }
    .empty .title { margin: 0; font: var(--mk-title-m); }
    .row { display: flex; flex-wrap: wrap; align-items: end; gap: 12px 16px; }
    .row > mk-field { flex: 1 1 140px; max-inline-size: 200px; }
    .ranking, .lines { display: grid; gap: 10px; }
    .vendors { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
    .vendor { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 12px 16px; border-radius: var(--mk-card-radius); }
    .vendor.winner { outline: 2px solid var(--mk-primary); }
    .rank { display: grid; place-items: center; inline-size: 36px; block-size: 36px; border-radius: 50%; background: var(--mk-surface-container-high); color: var(--mk-on-surface); font: var(--mk-title-s); }
    .winner .rank { background: var(--mk-primary); color: var(--mk-on-primary); }
    .who { display: grid; flex: 1 1 220px; min-inline-size: 0; }
    .name { color: var(--mk-on-surface); font: var(--mk-title-s); text-decoration: none; }
    .name:hover { text-decoration: underline; }
    .name:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .score { display: flex; align-items: center; gap: 8px; min-inline-size: 160px; }
    .bar { flex: 1; block-size: 8px; border-radius: 4px; background: var(--mk-surface-container-highest); overflow: hidden; }
    .fill { display: block; block-size: 100%; background: var(--mk-primary); border-radius: 4px; transition: inline-size var(--mk-duration-medium, 200ms) var(--mk-easing-standard, ease); }
    @media (prefers-reduced-motion: reduce) { .fill { transition: none; } }
    .total { font: var(--mk-title-s); }
    .line { display: grid; gap: 8px; padding: 12px 16px; border-radius: var(--mk-card-radius); }
    .line-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 12px; }
    .n { color: var(--mk-on-surface-variant); font: var(--mk-label-l); }
    .item { font: var(--mk-title-s); flex: 1 1 200px; }
    .table-wrap { overflow-x: auto; }
    .table { inline-size: 100%; min-inline-size: 720px; border-collapse: collapse; font: var(--mk-body-m); }
    th { padding: 6px 8px; font: var(--mk-label-m); color: var(--mk-on-surface-variant); text-align: start; border-block-end: 1px solid var(--mk-outline-variant); white-space: nowrap; }
    td { padding: 6px 8px; border-block-end: 1px solid var(--mk-outline-variant); vertical-align: middle; }
    td mk-badge { margin-inline-start: 6px; }
    .num { text-align: end; }
    tr.best td { background: var(--mk-primary-container); color: var(--mk-on-primary-container); }
    tr.expired td { color: var(--mk-on-surface-variant); }
    .choice { inline-size: 18px; block-size: 18px; accent-color: var(--mk-primary); }
    .choice:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .award { grid-template-columns: minmax(200px, 1fr) repeat(2, minmax(160px, 200px)) auto; align-items: end; position: sticky; inset-block-end: 12px; z-index: 1; }
    @media (max-width: 899px) { .award { grid-template-columns: 1fr; position: static; } }
    .award-text { display: grid; gap: 4px; }
    .created ul { margin: 0; padding-inline-start: 18px; display: grid; gap: 4px; }
    .created a { color: var(--mk-primary); font-weight: 600; }
  `,
})
export class RfqComparePage {
  private readonly api = inject(PurchasingApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  private readonly router = inject(Router);
  private readonly confirm = inject(ConfirmService);
  private readonly pageService = inject(PageService);
  private readonly session = inject(SessionService);
  protected readonly names = inject(PuNames);

  readonly id = input.required<string>();
  protected readonly sensitive = SENSITIVE;
  protected readonly tones = VENDOR_TONES;
  protected readonly orderRoute = PU_TYPES.order.route;

  protected readonly rfq = signal<RfqDto | null>(null);
  protected readonly comparison = signal<RfqComparisonDto | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly awarding = signal(false);
  protected readonly choices = signal<Record<string, string>>({});
  protected readonly created = signal<AwardedOrder[]>([]);
  private loaded = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  protected readonly weights = inject(FormBuilder).nonNullable.group({ price: [null as number | null], lead: [null as number | null], terms: [null as number | null] });
  protected readonly awardForm = inject(FormBuilder).nonNullable.group({ documentDate: [todayIso(), Validators.required], expectedDate: [null as string | null] });

  protected readonly title = computed(() => {
    const r = this.rfq();
    return r ? this.i18n.t('purchasing.compare.title', { number: displayNumber(r) }) : this.i18n.t('purchasing.compare.titlePlain');
  });
  protected readonly state = computed<ViewState>(() => {
    if (this.error() && !this.comparison()) return 'error';
    const c = this.comparison();
    if (!c) return 'loading';
    return c.lines.every((l) => l.quotes.length === 0) ? 'empty' : 'content';
  });
  protected readonly vendors = computed<ComparisonVendorDto[]>(() => [...(this.comparison()?.vendors ?? [])].sort((a, b) => a.rank - b.rank));
  protected readonly showPrices = computed(() => (this.comparison()?.lines ?? []).some((l) => l.quotes.some((q) => Object.prototype.hasOwnProperty.call(q, 'unitPrice'))));
  protected readonly canAward = computed(() => this.rfq()?.status === 'Posted' && this.can('pu.orders.create'));
  protected readonly chosen = computed(() => {
    const c = this.comparison();
    return c ? awardLines(c, this.choices()) : [];
  });
  protected readonly orders = computed(() => ordersOf(this.chosen()));

  constructor() {
    effect(() => {
      const id = this.id();
      untracked(() => void this.loadAll(id));
    });
    effect(() => this.pageService.setTitle(this.title()));
    // Changed weights re-rank once the typing pauses.
    this.weights.valueChanges.subscribe(() => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.load(), 400);
    });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  private can(permission: string): boolean {
    return this.session.can(permission, PURCHASING_MODULE);
  }

  private async loadAll(id: string): Promise<void> {
    this.error.set(null);
    try {
      this.rfq.set(await this.api.rfq(id));
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
      return;
    }
    await this.load();
  }

  async load(): Promise<void> {
    clearTimeout(this.timer);
    const w = this.weights.getRawValue();
    try {
      const c = await this.api.comparison(this.id(), { priceWeight: w.price, leadTimeWeight: w.lead, paymentTermsWeight: w.terms });
      this.comparison.set(c);
      this.error.set(null);
      if (!this.loaded) {
        this.loaded = true;
        this.weights.reset({ price: c.priceWeight, lead: c.leadTimeWeight, terms: c.paymentTermsWeight }, { emitEvent: false });
      }
      this.choices.set(defaultChoices(c));
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
      if (this.comparison()) this.notify.error(failure);
    }
  }

  protected resetWeights(): void {
    this.weights.reset({ price: null, lead: null, terms: null }, { emitEvent: false });
    this.loaded = false;
    void this.load();
  }

  protected ranked(line: ComparisonLineDto) {
    return rankedQuotes(line);
  }

  protected choose(line: ComparisonLineDto, vendorId: string): void {
    this.choices.update((c) => ({ ...c, [line.lineId]: vendorId }));
  }

  protected scoreDetail(price: number, lead: number, terms: number): string {
    const pct = (n: number) => `${Math.round(n * 1000) / 10}%`;
    return this.i18n.t('purchasing.compare.scoreDetail', { price: pct(price), lead: pct(lead), terms: pct(terms) });
  }

  protected async awardVendor(vendor: ComparisonVendorDto): Promise<void> {
    const ok = await this.confirm.ask({
      titleKey: 'purchasing.compare.awardAllTitle',
      messageKey: 'purchasing.compare.awardAllText',
      params: { vendor: vendor.vendorName },
      acceptKey: 'purchasing.compare.awardAll',
    });
    if (ok) await this.award({ documentDate: this.awardForm.controls.documentDate.value, vendorId: vendor.vendorId, expectedDate: this.awardForm.controls.expectedDate.value });
  }

  protected async awardChosen(): Promise<void> {
    if (this.awardForm.invalid || this.chosen().length === 0) {
      this.awardForm.markAllAsTouched();
      return;
    }
    const v = this.awardForm.getRawValue();
    await this.award({ documentDate: v.documentDate, expectedDate: v.expectedDate, lines: this.chosen() });
  }

  private async award(body: AwardBody): Promise<void> {
    this.awarding.set(true);
    try {
      const orders = await this.api.award(this.id(), body);
      this.created.set(orders);
      this.notify.success('purchasing.compare.awardedToast', { count: orders.length });
      if (orders.length === 1) {
        await this.router.navigate([PU_TYPES.order.route, orders[0].id]);
        return;
      }
      await this.loadAll(this.id());
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.awarding.set(false);
    }
  }
}
