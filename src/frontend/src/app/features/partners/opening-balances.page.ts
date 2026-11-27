import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ImportsApi } from '../../core/api/api-workspace';
import type { OpenItemRow } from '../../core/api/api-partners.types';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { perm } from '../../core/session/permission-keys';
import { SessionService } from '../../core/session/session.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import { saveBlob } from '../../shared/data-grid/saved-filters';
import { MkButton } from '../../shared/ui/button';
import { Badge } from '../../shared/ui/chips';
import { Icon } from '../../shared/ui/icon/icon';
import { Page } from '../../shared/ui/page';
import { EntryDrawer } from './entry-drawer';
import { PARTNERS, PARTNERS_MODULE } from './partners.access';
import { scopedListSource } from './scoped-list';

const IMPORT = 'bp.openingBalances';

/**
 * Opening balances of customers and vendors: what was open on the day the company started on Makhazin, one row per open
 * invoice, credit note, payment or advance, brought in from Excel. The import posts one opening entry per date against
 * the opening-balances account; the items here are then settled like any other.
 */
@Component({
  selector: 'mk-opening-balances-page',
  imports: [TranslatePipe, RouterLink, Page, DataGrid, GridCell, MkButton, Badge, Icon, EntryDrawer],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'partners.opening.title' | t" [subtitle]="'partners.opening.hint' | t" width="wide">
      @if (canImport()) {
        <ng-container ngProjectAs="[mkActions]">
          <button type="button" mkButton="outlined" [loading]="downloading()" (click)="template()"><mk-icon name="download" />{{ 'imports.template' | t }}</button>
          <a mkButton="filled" [routerLink]="['/imports', importKey]"><mk-icon name="file-up" />{{ 'partners.opening.import' | t }}</a>
        </ng-container>
      }
      <ol class="steps mk-panel">
        <li>{{ 'partners.opening.step1' | t }}</li>
        <li>{{ 'partners.opening.step2' | t }}</li>
        <li>{{ 'partners.opening.step3' | t }}</li>
      </ol>
      <mk-data-grid
        gridId="partners.opening"
        [source]="list"
        [emptyTitle]="'partners.opening.empty' | t"
        [emptyMessage]="'partners.opening.emptyHint' | t"
        (rowClick)="open($event)"
      >
        <ng-template mkCell="kind" let-row>{{ 'partners.kinds.' + $any(row).kind | t }}</ng-template>
        <ng-template mkCell="isOpen" let-row>
          <mk-badge [tone]="$any(row).isOpen ? 'info' : 'neutral'">{{ ($any(row).isOpen ? 'partners.ledger.open' : 'partners.ledger.closed') | t }}</mk-badge>
        </ng-template>
      </mk-data-grid>
    </mk-page>
    <mk-entry-drawer [(visible)]="drawerOpen" [entryId]="drawerEntry()" (changed)="list.reload()" />
  `,
  styles: `
    .steps { display: grid; gap: 4px; margin: 0 0 16px; padding: 12px 16px; padding-inline-start: 36px; border-radius: var(--mk-panel-radius, var(--mk-card-radius)); font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
  `,
})
export class OpeningBalancesPage {
  private readonly imports = inject(ImportsApi);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly session = inject(SessionService);

  protected readonly importKey = IMPORT;
  protected readonly canImport = computed(() => this.session.can(perm(PARTNERS.ledger, 'create'), PARTNERS_MODULE) && this.session.hasModule('workspace'));
  protected readonly downloading = signal(false);
  protected readonly drawerOpen = signal(false);
  protected readonly drawerEntry = signal<string | null>(null);

  protected readonly list = scopedListSource<OpenItemRow>('bp.openItems', signal({ sourceType: 'bp.openingBalance' }), {
    columns: {
      entryNumber: { hidden: true },
      partnerCode: { ltr: true },
      partnerName: { mobile: 'title' },
      role: { value: (r) => this.i18n.t(`partners.roles.${r.role}`) },
      kind: { type: 'custom', mobile: 'subtitle' },
      sourceNumber: { ltr: true, mobile: 'meta' },
      currencyCode: { ltr: true, width: '90px' },
      dueDate: { mobile: 'meta' },
      remaining: { mobile: 'meta' },
      isOpen: { type: 'custom', mobile: 'status', width: '110px' },
      onHold: { hidden: true },
    },
  });

  constructor() {
    void this.list.load();
  }

  protected open(row: OpenItemRow): void {
    this.drawerEntry.set(row.id);
    this.drawerOpen.set(true);
  }

  protected async template(): Promise<void> {
    this.downloading.set(true);
    try {
      const file = await this.imports.template(IMPORT, this.i18n.locale());
      saveBlob(file.blob, file.fileName ?? `${IMPORT}-template.xlsx`);
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.downloading.set(false);
    }
  }
}
