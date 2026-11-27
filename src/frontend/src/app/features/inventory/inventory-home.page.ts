import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { InventoryApi } from '../../core/api/api-inventory';
import { ListsApi } from '../../core/api/api-workspace';
import type { ListFilter } from '../../core/api/api-types';
import { isApiError } from '../../core/api/api-error';
import { ErrorMessages } from '../../core/errors/error-messages';
import { I18n } from '../../core/i18n/i18n.service';
import { NumberPipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { SessionService } from '../../core/session/session.service';
import { Icon } from '../../shared/ui/icon/icon';
import type { IconName } from '../../shared/ui/icon/icons.generated';
import { Page } from '../../shared/ui/page';
import { Skeleton } from '../../shared/ui/skeleton';
import { INVENTORY_MODULE } from './inventory.access';
import { anyOf, eq } from './shared/inv-list';
import { ScanBox, ScanFeedback } from './shared/scan-box';

/** A number of things waiting: a list and its conditions, and the screen that shows them. */
export interface HomeCounter {
  key: string;
  icon: IconName;
  permission: string;
  list: string;
  filters: ListFilter[];
  url: string;
  query?: Record<string, string>;
  /** A count above zero is a problem, not just work. */
  alarm?: boolean;
}

export const HOME_COUNTERS: readonly HomeCounter[] = [
  { key: 'receipts', icon: 'arrow-down-to-line', permission: 'inv.flows.view', list: 'inv.flows', filters: [eq('direction', 'Inbound'), anyOf('status', ['Open', 'InProgress'])], url: '/inventory/flows' },
  { key: 'deliveries', icon: 'arrow-up-from-line', permission: 'inv.flows.view', list: 'inv.flows', filters: [eq('direction', 'Outbound'), anyOf('status', ['Open', 'InProgress'])], url: '/inventory/flows', query: { tab: 'deliveries' } },
  { key: 'inTransit', icon: 'truck', permission: 'inv.transfers.view', list: 'inv.transfers', filters: [eq('status', 'Posted'), eq('useInTransit', true), eq('closed', false)], url: '/inventory/transfers' },
  { key: 'counts', icon: 'clipboard-pen', permission: 'inv.counts.view', list: 'inv.counts', filters: [eq('status', 'Draft')], url: '/inventory/counts' },
  { key: 'suggestions', icon: 'package-plus', permission: 'inv.replenishment.view', list: 'inv.replenishment', filters: [eq('status', 'Open')], url: '/inventory/replenishment' },
  { key: 'negative', icon: 'trending-down', permission: 'inv.stock.view', list: 'inv.stock', filters: [eq('isNegative', true)], url: '/inventory/stock', query: { tab: 'negative' }, alarm: true },
];

interface HomeLink {
  key: string;
  icon: IconName;
  url: string;
  query?: Record<string, string>;
  /** Any of these opens it. */
  anyOf: readonly string[];
}

interface HomeSection {
  key: string;
  links: readonly HomeLink[];
}

export const HOME_SECTIONS: readonly HomeSection[] = [
  {
    key: 'daily',
    links: [
      { key: 'flows', icon: 'forklift', url: '/inventory/flows', anyOf: ['inv.flows.view'] },
      { key: 'transfers', icon: 'arrow-left-right', url: '/inventory/transfers', anyOf: ['inv.transfers.view'] },
      { key: 'requests', icon: 'clipboard-list', url: '/inventory/transfer-requests', anyOf: ['inv.transferRequests.view'] },
      { key: 'counts', icon: 'clipboard-pen', url: '/inventory/counts', anyOf: ['inv.counts.view'] },
    ],
  },
  {
    key: 'stock',
    links: [
      { key: 'items', icon: 'box', url: '/inventory/items', anyOf: ['inv.items.view'] },
      { key: 'stock', icon: 'boxes', url: '/inventory/stock', anyOf: ['inv.stock.view'] },
      { key: 'batches', icon: 'package-search', url: '/inventory/stock', query: { tab: 'batches' }, anyOf: ['inv.stock.view'] },
      { key: 'commitments', icon: 'package-check', url: '/inventory/stock', query: { tab: 'commitments' }, anyOf: ['inv.stock.view'] },
      { key: 'replenishment', icon: 'package-plus', url: '/inventory/replenishment', anyOf: ['inv.replenishment.view'] },
    ],
  },
  {
    key: 'documents',
    links: [
      { key: 'openings', icon: 'package-open', url: '/inventory/openings', anyOf: ['inv.opening.view'] },
      { key: 'scraps', icon: 'package-minus', url: '/inventory/scraps', anyOf: ['inv.scrap.view'] },
      { key: 'issues', icon: 'arrow-up-from-line', url: '/inventory/internal-issues', anyOf: ['inv.internalIssue.view'] },
    ],
  },
  {
    key: 'tools',
    links: [
      { key: 'labels', icon: 'tags', url: '/inventory/labels', anyOf: ['inv.labels.print'] },
      { key: 'reports', icon: 'chart-column', url: '/inventory/reports', anyOf: ['inv.reports.view', 'inv.stock.view'] },
      { key: 'settings', icon: 'shelving-unit', url: '/inventory/settings', anyOf: ['inv.setup.view', 'inv.warehouses.view', 'inv.units.view', 'inv.categories.view', 'inv.labels.view'] },
    ],
  },
];

/**
 * The inventory hub (/inventory): scan anything to open its item, what is waiting (receipts and deliveries in the queue, transfers on the
 * way, counts not posted, reorder suggestions, stock below zero), and the module's screens grouped by job, each as far as the user may
 * open it.
 */
@Component({
  selector: 'mk-inventory-home-page',
  imports: [RouterLink, TranslatePipe, NumberPipe, Page, Icon, Skeleton, ScanBox],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'inventory.title' | t" [subtitle]="'inventory.home.hint' | t" width="wide">
      @if (canScan) {
        <section class="scan" [attr.aria-label]="'inventory.home.scan' | t">
          <mk-inv-scan-box inputId="inv-home-scan" [label]="'inventory.home.scan' | t" [feedback]="feedback()" [busy]="scanning()" (scanned)="scan($event)" />
        </section>
      }

      @if (counters().length) {
        <section class="counters" [attr.aria-label]="'inventory.home.waiting' | t">
          @for (c of counters(); track c.key) {
            <a class="counter mk-enter" [routerLink]="c.url" [queryParams]="c.query ?? null" [class.alarm]="c.alarm && (counts()[c.key] ?? 0) > 0">
              <mk-icon [name]="c.icon" [size]="22" />
              <span class="count">
                @if (counts()[c.key] === undefined) {
                  <mk-skeleton width="36px" height="24px" />
                } @else if (counts()[c.key] === null) {
                  <span class="muted">—</span>
                } @else {
                  <bdi dir="ltr" class="mk-num">{{ counts()[c.key] | mkNumber }}</bdi>
                }
              </span>
              <span class="label">{{ 'inventory.home.counters.' + c.key | t }}</span>
            </a>
          }
        </section>
      }

      @for (section of sections(); track section.key) {
        <section class="section" [attr.aria-labelledby]="'inv-home-' + section.key">
          <h2 [id]="'inv-home-' + section.key">{{ 'inventory.home.sections.' + section.key | t }}</h2>
          <div class="links">
            @for (link of section.links; track link.key) {
              <a class="tile" [routerLink]="link.url" [queryParams]="link.query ?? null">
                <mk-icon [name]="link.icon" [size]="22" />
                <span class="text"><span class="title">{{ 'inventory.home.links.' + link.key | t }}</span><span class="hint">{{ 'inventory.home.linkHints.' + link.key | t }}</span></span>
              </a>
            }
          </div>
        </section>
      }
    </mk-page>
  `,
  styles: `
    :host { display: block; }
    .scan { max-inline-size: 560px; margin-block-end: 16px; }
    .counters { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(min(170px, 100%), 1fr)); margin-block-end: 20px; }
    .counter { display: grid; grid-template-columns: auto 1fr; grid-template-rows: auto auto; column-gap: 12px; align-items: center; padding: 14px 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); color: var(--mk-on-surface); text-decoration: none; }
    :host-context([data-density='desktop']) .counter { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .counter mk-icon { grid-row: span 2; color: var(--mk-primary); }
    .counter:hover { background: var(--mk-state-hover); }
    .counter:focus-visible, .tile:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .counter.alarm mk-icon, .counter.alarm .count { color: var(--mk-error); }
    .count { font: var(--mk-headline-s); font-weight: 600; min-block-size: 28px; }
    .label { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .muted { color: var(--mk-on-surface-variant); }
    .section { display: grid; gap: 10px; margin-block-end: 20px; }
    h2 { margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .links { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(min(250px, 100%), 1fr)); }
    .tile { display: flex; align-items: start; gap: 14px; padding: 14px 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); color: var(--mk-on-surface); text-decoration: none; }
    :host-context([data-density='desktop']) .tile { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .tile:hover { background: var(--mk-state-hover); }
    .tile mk-icon { color: var(--mk-primary); }
    .text { display: grid; gap: 2px; min-inline-size: 0; }
    .title { font: var(--mk-title-s); }
    .hint { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
  `,
})
export class InventoryHomePage {
  private readonly lists = inject(ListsApi);
  private readonly api = inject(InventoryApi);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);
  private readonly router = inject(Router);

  protected readonly canScan = this.session.can('inv.items.view', INVENTORY_MODULE);
  protected readonly counters = computed(() => HOME_COUNTERS.filter((c) => this.session.can(c.permission, INVENTORY_MODULE)));
  protected readonly sections = computed(() =>
    HOME_SECTIONS.map((s) => ({ ...s, links: s.links.filter((l) => this.session.canAny(l.anyOf, INVENTORY_MODULE)) })).filter((s) => s.links.length > 0),
  );
  /** Per counter: undefined while loading, null when it could not be read. */
  protected readonly counts = signal<Record<string, number | null | undefined>>({});
  protected readonly scanning = signal(false);
  protected readonly feedback = signal<ScanFeedback | null>(null);
  private sequence = 0;

  constructor() {
    effect(() => {
      this.branches.branch();
      untracked(() => void this.loadCounts());
    });
  }

  private async loadCounts(): Promise<void> {
    const run = ++this.sequence;
    this.counts.set({});
    await Promise.all(
      this.counters().map(async (c) => {
        let value: number | null;
        try {
          value = (await this.lists.query(c.list, { page: 1, pageSize: 1, filters: c.filters, includeCustomFields: false })).total;
        } catch {
          value = null;
        }
        if (run === this.sequence) this.counts.update((all) => ({ ...all, [c.key]: value }));
      }),
    );
  }

  protected async scan(code: string): Promise<void> {
    this.scanning.set(true);
    try {
      const hit = await this.api.scan(code);
      await this.router.navigate(['/inventory/items', hit.itemId]);
    } catch (failure) {
      const text = isApiError(failure) && failure.status === 404 ? this.i18n.t('inventory.home.scanNotFound', { code }) : this.errors.describe(failure);
      this.feedback.set({ tone: 'error', text, id: Date.now() });
    } finally {
      this.scanning.set(false);
    }
  }
}
