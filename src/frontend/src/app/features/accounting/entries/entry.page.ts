import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AccountingApi } from '../../../core/api/api-accounting';
import type { DimensionValueDto, LedgerEntryDto, LedgerEntryLineDto } from '../../../core/api/api-accounting.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, DatePipe, DigitsPipe, RatePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SessionService } from '../../../core/session/session.service';
import { Lookups } from '../../../shared/lookups/lookups';
import { Badge } from '../../../shared/ui/chips';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import { EntrySources } from '../common/entry-sources';

/**
 * A posted ledger entry (`/accounting/entries/:id`), or every entry of a document
 * (`/accounting/entries/source/:type/:sourceId`, the "journal entry" button of other modules): its
 * source document, its lines in both currencies, the entry it reverses. Posted entries never change.
 */
@Component({
  selector: 'mk-entry-page',
  imports: [RouterLink, TranslatePipe, DatePipe, DigitsPipe, AmountPipe, RatePipe, Badge, EmptyState, Icon, Page, Skeleton, StateSwitcher, StateTemplate],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()" width="wide">
      <mk-state-switcher [state]="state()" [errorMessage]="error()" (retry)="load()">
        <ng-template mkState="loading">
          <div class="skeleton" aria-hidden="true"><mk-skeleton height="120px" radius="18px" /><mk-skeleton height="240px" radius="18px" /></div>
        </ng-template>
        <ng-template mkState="empty">
          <mk-empty-state [title]="'accounting.entries.noneTitle' | t" [message]="'accounting.entries.noneText' | t" />
        </ng-template>
        <ng-template mkState="content">
          <div class="entries">
            @for (entry of entries(); track entry.id) {
              <article class="entry mk-enter-item">
                <header>
                  <h2>{{ 'accounting.entries.entry' | t }} <bdi dir="ltr">{{ entry.entryNumber | mkDigits }}</bdi></h2>
                  @if (entry.kind !== 'Standard') {
                    <mk-badge tone="info">{{ 'accounting.entryKind.' + entry.kind | t }}</mk-badge>
                  }
                  <mk-badge>{{ 'accounting.origin.' + entry.origin | t }}</mk-badge>
                  @if (entry.reversalOfEntryId; as original) {
                    <a class="chip" [routerLink]="['/accounting/entries', original]"><mk-icon name="undo" [size]="16" />{{ 'accounting.entries.reverses' | t }}</a>
                  }
                </header>
                <dl class="facts">
                  <div><dt>{{ 'accounting.journals.date' | t }}</dt><dd>{{ entry.date | mkDate }}</dd></div>
                  <div>
                    <dt>{{ 'accounting.entries.source' | t }}</dt>
                    <dd>
                      @if (sources.route(entry.sourceType, entry.sourceId); as route) {
                        <a [routerLink]="route">{{ sources.name(entry.sourceType) }} <bdi dir="ltr">{{ entry.sourceNumber ?? '' | mkDigits }}</bdi></a>
                      } @else {
                        {{ sources.name(entry.sourceType) }} <bdi dir="ltr">{{ entry.sourceNumber ?? '' | mkDigits }}</bdi>
                      }
                    </dd>
                  </div>
                  @if (entry.step) {
                    <div><dt>{{ 'accounting.entries.step' | t }}</dt><dd><bdi dir="ltr">{{ entry.step }}</bdi></dd></div>
                  }
                  <div><dt>{{ 'accounting.journals.currency' | t }}</dt><dd><bdi dir="ltr">{{ entry.currencyCode }}</bdi>@if (entry.exchangeRate !== 1) { · <bdi dir="ltr">{{ entry.exchangeRate | mkRate }}</bdi>}</dd></div>
                  <div><dt>{{ 'accounting.entries.postedAt' | t }}</dt><dd>{{ entry.postedAt | mkDate: 'datetime' }}@if (userName(entry.postedBy); as name) { · {{ name }}}</dd></div>
                  @if (entry.description) {
                    <div class="wide"><dt>{{ 'accounting.journals.description' | t }}</dt><dd dir="auto">{{ entry.description }}</dd></div>
                  }
                  @if (entry.reference) {
                    <div><dt>{{ 'accounting.journals.reference' | t }}</dt><dd dir="auto">{{ entry.reference }}</dd></div>
                  }
                </dl>
                <div class="scroll" tabindex="0" role="region" [attr.aria-label]="'accounting.journals.lines' | t">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">#</th>
                        <th scope="col">{{ 'lines.account' | t }}</th>
                        <th scope="col">{{ 'lines.description' | t }}</th>
                        <th scope="col">{{ 'accounting.journals.branch' | t }}</th>
                        <th scope="col">{{ 'accounting.entries.dimensions' | t }}</th>
                        @if (foreign(entry)) {
                          <th scope="col" class="num">{{ 'accounting.entries.inCurrency' | t }}</th>
                        }
                        <th scope="col" class="num">{{ 'lines.debit' | t }}</th>
                        <th scope="col" class="num">{{ 'lines.credit' | t }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (line of entry.lines; track line.lineNo) {
                        <tr>
                          <td><bdi dir="ltr">{{ line.lineNo | mkDigits }}</bdi></td>
                          <td>
                            <a [routerLink]="'/accounting/reports/general-ledger'" [queryParams]="{ accountId: line.accountId, companyId: entry.companyId }"><bdi dir="ltr" class="code">{{ line.accountCode | mkDigits }}</bdi> {{ accountName(line) }}</a>
                          </td>
                          <td dir="auto">{{ line.description }}@if (line.reference) { <span class="ref">{{ line.reference }}</span>}</td>
                          <td>{{ branchName(line.branchId) }}</td>
                          <td>{{ dimensionsOf(line) }}</td>
                          @if (foreign(entry)) {
                            <td class="num">
                              @if (line.debit || line.credit) {
                                <bdi dir="ltr" class="mk-num">{{ line.debit || line.credit | mkAmount: line.currencyCode }} {{ line.currencyCode }}</bdi>
                              }
                            </td>
                          }
                          <td class="num">@if (line.debitBase) {<bdi dir="ltr" class="mk-num">{{ line.debitBase | mkAmount: base(entry) }}</bdi>}</td>
                          <td class="num">@if (line.creditBase) {<bdi dir="ltr" class="mk-num">{{ line.creditBase | mkAmount: base(entry) }}</bdi>}</td>
                        </tr>
                      }
                    </tbody>
                    <tfoot>
                      <tr>
                        <td></td>
                        <td [attr.colspan]="foreign(entry) ? 5 : 4">{{ 'lines.totals' | t }}</td>
                        <td class="num"><bdi dir="ltr" class="mk-num">{{ sum(entry, 'debitBase') | mkAmount: base(entry) }}</bdi></td>
                        <td class="num"><bdi dir="ltr" class="mk-num">{{ sum(entry, 'creditBase') | mkAmount: base(entry) }}</bdi></td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                @if (sum(entry, 'debitBase') !== entry.totalDebitBase || sum(entry, 'creditBase') !== entry.totalCreditBase) {
                  <p class="hint"><mk-icon name="info-circle" [size]="16" />{{ 'accounting.entries.partial' | t }}</p>
                }
              </article>
            }
          </div>
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styles: `
    .skeleton, .entries { display: grid; gap: 16px; min-inline-size: 0; }
    .entry { display: grid; gap: 14px; min-inline-size: 0; padding: 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); border: 1px solid var(--mk-outline-variant); }
    header { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    h2 { margin: 0; font: var(--mk-title-m); }
    .chip { display: inline-flex; align-items: center; gap: 6px; padding: 4px 12px; border: 1px solid var(--mk-outline-variant); border-radius: 999px; color: var(--mk-on-surface); font: var(--mk-label-l); text-decoration: none; }
    .facts { display: grid; gap: 10px 20px; margin: 0; grid-template-columns: repeat(auto-fill, minmax(min(200px, 100%), 1fr)); }
    .facts .wide { grid-column: 1 / -1; }
    dt { font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    dd { margin: 2px 0 0; font: var(--mk-body-m); }
    a { color: var(--mk-primary); }
    td a { color: inherit; text-decoration: none; }
    td a:hover { text-decoration: underline; }
    .scroll { overflow-x: auto; }
    table { inline-size: 100%; min-inline-size: 820px; border-collapse: collapse; font: var(--mk-body-m); }
    th { padding: 8px; text-align: start; background: var(--mk-panel); color: var(--mk-on-surface-variant); font: var(--mk-label-m); }
    td { padding: 8px; border-block-end: 1px solid var(--mk-outline-variant); vertical-align: top; }
    tfoot td { border-block-end: 0; font-weight: 600; }
    .num { text-align: end; white-space: nowrap; }
    .code, .ref { color: var(--mk-on-surface-variant); }
    .ref { font: var(--mk-body-s); }
    .hint { display: flex; align-items: center; gap: 6px; margin: 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
  `,
})
export class EntryPage {
  private readonly api = inject(AccountingApi);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  private readonly lookups = inject(Lookups);
  private readonly session = inject(SessionService);
  protected readonly sources = inject(EntrySources);

  readonly id = input<string | null>(null);
  readonly type = input<string | null>(null);
  readonly sourceId = input<string | null>(null);

  protected readonly entries = signal<LedgerEntryDto[] | null>(null);
  protected readonly error = signal<string | null>(null);
  private readonly users = signal<Record<string, string>>({});
  private readonly values = signal<Map<string, DimensionValueDto>>(new Map());

  protected readonly state = computed<ViewState>(() => (this.error() ? 'error' : this.entries() === null ? 'loading' : this.entries()!.length ? 'content' : 'empty'));
  protected readonly title = computed(() => {
    const first = this.entries()?.[0];
    const digits = first ? this.i18n.t('accounting.entries.title', { number: String(first.entryNumber) }) : this.i18n.t('accounting.entries.entry');
    return this.id() ? digits : first ? `${this.sources.name(first.sourceType)} ${first.sourceNumber ?? ''}`.trim() : this.i18n.t('accounting.entries.entry');
  });

  constructor() {
    effect(() => {
      this.id();
      this.type();
      this.sourceId();
      untracked(() => void this.load());
    });
  }

  protected async load(): Promise<void> {
    this.error.set(null);
    try {
      const id = this.id();
      const entries = id ? [await this.api.entry(id)] : await this.api.entriesOf(this.type() ?? '', this.sourceId() ?? '');
      this.entries.set(entries);
      void this.loadNames(entries);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    }
  }

  /** The names behind the ids on the lines; without the permission they stay out. */
  private async loadNames(entries: LedgerEntryDto[]): Promise<void> {
    const companyId = entries[0]?.companyId;
    if (!companyId) return;
    const lines = entries.flatMap((e) => e.lines);
    const kinds = [
      ['CostCenter', lines.some((l) => l.costCenterId)],
      ['Project', lines.some((l) => l.projectId)],
      ['SalesRep', lines.some((l) => l.salesRepId)],
    ] as const;
    if (this.session.can('gl.dimensions.view', 'accounting')) {
      const lists = await Promise.all(kinds.filter(([, used]) => used).map(([kind]) => this.lookups.dimensionValues(kind, companyId).catch(() => [] as DimensionValueDto[])));
      this.values.set(new Map(lists.flat().map((v) => [v.id, v])));
    }
    for (const userId of new Set(entries.map((e) => e.postedBy).filter((u): u is string => !!u))) {
      const user = await this.lookups.user(userId).catch(() => null);
      if (user) this.users.update((all) => ({ ...all, [userId]: user.displayName }));
    }
  }

  protected userName(id: string | null): string | null {
    return id ? (this.users()[id] ?? null) : null;
  }

  protected base(entry: LedgerEntryDto): string {
    return this.branches.companies().find((c) => c.id === entry.companyId)?.baseCurrency ?? 'EGP';
  }

  protected foreign(entry: LedgerEntryDto): boolean {
    return entry.lines.some((l) => l.currencyCode !== this.base(entry));
  }

  protected accountName(line: LedgerEntryLineDto): string {
    return this.i18n.locale() === 'ar' ? line.accountNameAr : line.accountNameEn;
  }

  protected branchName(id: string): string {
    const branch = this.branches.branches().find((b) => b.id === id);
    return branch ? this.i18n.name(branch) : '';
  }

  protected dimensionsOf(line: LedgerEntryLineDto): string {
    return [line.costCenterId, line.projectId, line.salesRepId]
      .map((id) => (id ? this.values().get(id) : undefined))
      .filter((v): v is DimensionValueDto => !!v)
      .map((v) => this.i18n.name(v))
      .join(' · ');
  }

  protected sum(entry: LedgerEntryDto, field: 'debitBase' | 'creditBase'): number {
    return Math.round(entry.lines.reduce((total, l) => total + l[field], 0) * 10 ** 6) / 10 ** 6;
  }
}
