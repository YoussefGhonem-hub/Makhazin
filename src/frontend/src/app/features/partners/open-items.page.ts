import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { OpenItemRow } from '../../core/api/api-partners.types';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { CanDirective } from '../../core/session/can.directive';
import { perm } from '../../core/session/permission-keys';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import { PartnerPicker } from '../../shared/pickers';
import { MkButton } from '../../shared/ui/button';
import { Badge } from '../../shared/ui/chips';
import { Icon } from '../../shared/ui/icon/icon';
import { Page } from '../../shared/ui/page';
import { MkRadioGroup } from '../../shared/ui/radio';
import { EntryDrawer } from './entry-drawer';
import { PARTNERS, PARTNERS_MODULE } from './partners.access';
import { scopedListSource } from './scoped-list';

type Show = 'open' | 'held' | 'all';

/**
 * The subledger (`bp.openItems`): every item of every customer and vendor in the user's branches — open ones, those on
 * payment hold, or all with the closed ones — with search, filters, group-by and export. A row opens the item.
 */
@Component({
  selector: 'mk-open-items-page',
  imports: [TranslatePipe, RouterLink, CanDirective, Page, DataGrid, GridCell, PartnerPicker, MkRadioGroup, MkButton, Badge, Icon, EntryDrawer],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'partners.ledger.title' | t" [subtitle]="'partners.ledger.hint' | t" width="wide">
      <a *mkCan="perm(PARTNERS.settlements, 'view'); module: MODULE" mkActions mkButton="outlined" routerLink="/partners/settlements"><mk-icon name="handshake" />{{ 'partners.page.matches' | t }}</a>
      <mk-data-grid
        gridId="bp.openItems"
        [source]="list"
        [emptyTitle]="'partners.ledger.empty' | t"
        [emptyMessage]="'partners.ledger.emptyHint' | t"
        (rowClick)="open($event)"
      >
        <ng-container mkGridActions>
          <mk-radio-group appearance="segmented" [options]="roles()" [value]="roleValue()" (valueChange)="set({ role: $any($event) === 'all' ? null : $any($event) })" [ariaLabel]="'partners.page.ledger' | t" />
          <mk-radio-group appearance="segmented" [options]="shows()" [value]="showValue()" (valueChange)="set({ show: $any($event) === 'open' ? null : $any($event) })" [ariaLabel]="'partners.ledger.show' | t" />
          <mk-partner-picker class="partner" inputId="ledger-partner" [value]="partner()" (valueChange)="set({ partner: $event })" clearable [ariaLabel]="'partners.ledger.partner' | t" />
        </ng-container>
        <ng-template mkCell="kind" let-row>{{ ($any(row).isReversal ? 'partners.kinds.Reversal' : 'partners.kinds.' + $any(row).kind) | t }}</ng-template>
        <ng-template mkCell="isOpen" let-row>
          <mk-badge [tone]="$any(row).isOpen ? 'info' : 'neutral'">{{ ($any(row).isOpen ? 'partners.ledger.open' : 'partners.ledger.closed') | t }}</mk-badge>
        </ng-template>
        <ng-template mkCell="onHold" let-row>
          @if ($any(row).onHold) {
            <mk-badge tone="danger">{{ 'partners.holds.onHold' | t }}</mk-badge>
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>
    <mk-entry-drawer [(visible)]="drawerOpen" [entryId]="drawerEntry()" (changed)="list.reload()" />
  `,
  styles: `
    .partner { min-inline-size: 220px; }
  `,
})
export class OpenItemsPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  protected readonly PARTNERS = PARTNERS;
  protected readonly MODULE = PARTNERS_MODULE;
  protected readonly perm = perm;

  /** Query parameters: the partner, the ledger and what to show. */
  readonly partner = input<string | null>(null);
  readonly role = input<string | null>(null);
  readonly show = input<string | null>(null);

  protected readonly roleValue = computed(() => (this.role() === 'Customer' || this.role() === 'Vendor' ? this.role()! : 'all'));
  protected readonly showValue = computed<Show>(() => (this.show() === 'all' ? 'all' : this.show() === 'held' ? 'held' : 'open'));
  protected readonly roles = computed(() => [
    { value: 'all', label: this.i18n.t('partners.list.all') },
    { value: 'Customer', label: this.i18n.t('partners.customers') },
    { value: 'Vendor', label: this.i18n.t('partners.vendors') },
  ]);
  protected readonly shows = computed(() => (['open', 'held', 'all'] as const).map((value) => ({ value, label: this.i18n.t(`partners.ledger.shows.${value}`) })));

  private readonly fixed = computed(() => {
    const fixed: Record<string, string> = {};
    const company = this.branches.company();
    if (company && this.branches.companies().length > 1) fixed['companyId'] = company.id;
    if (this.partner()) fixed['partnerId'] = this.partner()!;
    if (this.roleValue() !== 'all') fixed['role'] = this.roleValue();
    if (this.showValue() === 'open') fixed['isOpen'] = 'true';
    if (this.showValue() === 'held') fixed['onHold'] = 'true';
    return fixed;
  });

  protected readonly list = scopedListSource<OpenItemRow>('bp.openItems', this.fixed, {
    columns: {
      entryNumber: { hidden: true },
      partnerCode: { ltr: true, hidden: true },
      partnerName: { mobile: 'title' },
      role: { value: (r) => this.i18n.t(`partners.roles.${r.role}`) },
      kind: { type: 'custom', mobile: 'subtitle' },
      sourceNumber: { ltr: true, mobile: 'meta', value: (r) => r.sourceNumber ?? '—' },
      currencyCode: { ltr: true, width: '90px' },
      dueDate: { mobile: 'meta' },
      remaining: { mobile: 'meta' },
      isOpen: { type: 'custom', mobile: 'status', width: '110px' },
      onHold: { type: 'custom', width: '120px' },
      branchId: { value: (r) => this.branchName(r.branchId) },
    },
  });

  protected readonly drawerOpen = signal(false);
  protected readonly drawerEntry = signal<string | null>(null);

  constructor() {
    void this.list.load();
  }

  private branchName(id: string): string {
    return this.i18n.name(this.branches.branches().find((b) => b.id === id));
  }

  protected set(params: Record<string, string | null>): void {
    void this.router.navigate([], { queryParams: params, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected open(row: OpenItemRow): void {
    this.drawerEntry.set(row.id);
    this.drawerOpen.set(true);
  }
}
