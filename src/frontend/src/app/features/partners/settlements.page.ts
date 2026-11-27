import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { SettlementRow } from '../../core/api/api-partners.types';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import { PartnerPicker } from '../../shared/pickers';
import { StatusChip } from '../../shared/ui/chips';
import { Page } from '../../shared/ui/page';
import { MkRadioGroup } from '../../shared/ui/radio';
import { scopedListSource } from './scoped-list';
import { SettlementDrawer } from './settlement-drawer';

/** Matches of payments, credit notes and advances with invoices (`bp.settlements`); a row opens the match, where it can be undone. */
@Component({
  selector: 'mk-settlements-page',
  imports: [TranslatePipe, Page, DataGrid, GridCell, PartnerPicker, MkRadioGroup, StatusChip, SettlementDrawer],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'partners.settlements.title' | t" [subtitle]="'partners.settlements.hint' | t" width="wide">
      <mk-data-grid
        gridId="bp.settlements"
        [source]="list"
        [emptyTitle]="'partners.settlements.empty' | t"
        [emptyMessage]="'partners.settlements.emptyHint' | t"
        (rowClick)="open($event)"
      >
        <ng-container mkGridActions>
          <mk-radio-group appearance="segmented" [options]="roles()" [value]="roleValue()" (valueChange)="set({ role: $any($event) === 'all' ? null : $any($event) })" [ariaLabel]="'partners.page.ledger' | t" />
          <mk-partner-picker class="partner" inputId="settlements-partner" [value]="partner()" (valueChange)="set({ partner: $event })" clearable [ariaLabel]="'partners.ledger.partner' | t" />
        </ng-container>
        <ng-template mkCell="status" let-row>
          <mk-status-chip [tone]="$any(row).status === 'Applied' ? 'primary' : 'outline'">{{ 'partners.settlements.status.' + $any(row).status | t }}</mk-status-chip>
        </ng-template>
      </mk-data-grid>
    </mk-page>
    <mk-settlement-drawer [(visible)]="drawerOpen" [settlementId]="drawerId()" (changed)="list.reload()" />
  `,
  styles: `
    .partner { min-inline-size: 220px; }
  `,
})
export class SettlementsPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);

  /** Query parameters: the partner and the ledger. */
  readonly partner = input<string | null>(null);
  readonly role = input<string | null>(null);

  protected readonly roleValue = computed(() => (this.role() === 'Customer' || this.role() === 'Vendor' ? this.role()! : 'all'));
  protected readonly roles = computed(() => [
    { value: 'all', label: this.i18n.t('partners.list.all') },
    { value: 'Customer', label: this.i18n.t('partners.customers') },
    { value: 'Vendor', label: this.i18n.t('partners.vendors') },
  ]);
  private readonly fixed = computed(() => {
    const fixed: Record<string, string> = {};
    const company = this.branches.company();
    if (company && this.branches.companies().length > 1) fixed['companyId'] = company.id;
    if (this.partner()) fixed['partnerId'] = this.partner()!;
    if (this.roleValue() !== 'all') fixed['role'] = this.roleValue();
    return fixed;
  });

  protected readonly list = scopedListSource<SettlementRow>('bp.settlements', this.fixed, {
    columns: {
      number: { width: '120px', mobile: 'meta' },
      partnerName: { mobile: 'title' },
      role: { value: (r) => this.i18n.t(`partners.roles.${r.role}`) },
      kind: { value: (r) => this.i18n.t(`partners.settlements.kind.${r.kind}`), mobile: 'subtitle' },
      status: { type: 'custom', mobile: 'status', width: '120px' },
      currencyCode: { ltr: true, width: '90px' },
      date: { mobile: 'meta' },
      amount: { mobile: 'meta' },
      sourceNumber: { ltr: true },
    },
  });

  protected readonly drawerOpen = signal(false);
  protected readonly drawerId = signal<string | null>(null);

  constructor() {
    void this.list.load();
  }

  protected set(params: Record<string, string | null>): void {
    void this.router.navigate([], { queryParams: params, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected open(row: SettlementRow): void {
    this.drawerId.set(row.id);
    this.drawerOpen.set(true);
  }
}
