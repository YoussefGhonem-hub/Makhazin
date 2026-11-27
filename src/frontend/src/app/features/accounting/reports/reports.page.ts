import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { Page } from '../../../shared/ui/page';
import { ACCOUNTING_MODULE } from '../accounting.access';
import { HubTile, HubTiles } from '../common/tiles';

const tile = (icon: HubTile['icon'], key: string, url: string): HubTile => ({ icon, titleKey: `accounting.reports.${key}`, bodyKey: `accounting.reports.about.${key}`, url, permission: 'gl.reports.view', module: ACCOUNTING_MODULE });

/** The financial reports of the general ledger (P5): statements, then the books. */
@Component({
  selector: 'mk-ledger-reports-page',
  imports: [TranslatePipe, Page, HubTiles],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'accounting.reports.title' | t" [subtitle]="'accounting.reports.hint' | t">
      <h2>{{ 'accounting.reports.statements' | t }}</h2>
      <mk-hub-tiles [tiles]="statements" />
      <h2>{{ 'accounting.reports.books' | t }}</h2>
      <mk-hub-tiles [tiles]="books" />
    </mk-page>
  `,
  styles: `h2 { margin-block: 20px 12px; font: var(--mk-title-m); } h2:first-of-type { margin-block-start: 0; }`,
})
export class ReportsPage {
  protected readonly statements: readonly HubTile[] = [
    tile('trending-up', 'incomeStatement', '/accounting/reports/income-statement'),
    tile('scale', 'balanceSheet', '/accounting/reports/balance-sheet'),
    tile('coins', 'cashFlow', '/accounting/reports/cash-flow'),
  ];
  protected readonly books: readonly HubTile[] = [
    tile('sigma', 'trialBalance', '/accounting/reports/trial-balance'),
    tile('book-open', 'generalLedger', '/accounting/reports/general-ledger'),
    tile('receipt-text', 'journal', '/accounting/reports/journal'),
  ];
}
