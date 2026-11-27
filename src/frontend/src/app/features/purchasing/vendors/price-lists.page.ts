import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PurchasingApi } from '../../../core/api/api-purchasing';
import type { VendorPriceDto } from '../../../core/api/api-purchasing.types';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid } from '../../../shared/data-grid/data-grid';
import { listSource } from '../../../shared/data-grid/list-source';
import { MkButton } from '../../../shared/ui/button';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Icon } from '../../../shared/ui/icon/icon';
import type { MenuItem } from '../../../shared/ui/menu';
import { Page } from '../../../shared/ui/page';
import { PU_LINKS, PURCHASING, PURCHASING_MODULE } from '../purchasing.access';
import { PuNames } from '../shared/pu-names';
import { VendorPriceDialog } from './vendor-price-dialog';

interface PriceRow {
  id: string;
  partnerId: string;
  itemId: string;
  unitId: string;
  currencyCode: string;
  unitPrice?: number;
  minQuantity: number;
  validFrom: string | null;
  validTo: string | null;
  vendorItemCode: string | null;
  leadTimeDays: number | null;
  isActive: boolean;
}

/**
 * Vendor price lists (SPEC §6, `/purchasing/price-lists`) on the list engine (`pu.priceLists`):
 * per vendor, item, unit and currency, a price from a minimum quantity with its validity; search,
 * filters, saved filters, group-by, Excel / PDF, the Excel import and the recycle bin. Prices are
 * read and written with "view purchase price" only.
 */
@Component({
  selector: 'mk-pu-price-lists-page',
  imports: [RouterLink, TranslatePipe, DataGrid, MkButton, Icon, Page, VendorPriceDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'purchasing.priceLists.title' | t" [subtitle]="'purchasing.priceLists.hint' | t" width="wide">
      @if (canWrite()) {
        <ng-container mkActions>
          <a mkButton="text" [routerLink]="recycleBin"><mk-icon name="recycle-bin" />{{ 'purchasing.priceLists.recycleBin' | t }}</a>
          <a mkButton="outlined" [routerLink]="importUrl"><mk-icon name="file-up" />{{ 'purchasing.priceLists.import' | t }}</a>
          <button type="button" mkButton="filled" (click)="create()"><mk-icon name="plus" />{{ 'purchasing.priceLists.new' | t }}</button>
        </ng-container>
      }
      @if (!prices()) {
        <p class="note"><mk-icon name="eye-slash" [size]="16" />{{ 'purchasing.priceLists.noPrices' | t }}</p>
      }
      <mk-data-grid
        gridId="pu.priceLists"
        [source]="list"
        [rowActions]="canWrite() ? rowActions : null"
        [emptyTitle]="'purchasing.priceLists.emptyTitle' | t"
        [emptyMessage]="'purchasing.priceLists.emptyMessage' | t"
        [emptyActionLabel]="canWrite() ? ('purchasing.priceLists.new' | t) : null"
        (emptyAction)="create()"
        (rowClick)="edit($event)"
      />
    </mk-page>
    <mk-pu-vendor-price-dialog [(visible)]="editing" [price]="current()" [baseCurrency]="baseCurrency()" (saved)="list.reload()" />
  `,
  styles: `
    .note { display: flex; align-items: center; gap: 8px; margin: 0 0 12px; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
  `,
})
export class PriceListsPage {
  private readonly api = inject(PurchasingApi);
  private readonly session = inject(SessionService);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly context = inject(BranchContext);
  private readonly names = inject(PuNames);

  protected readonly importUrl = PU_LINKS.imports(PURCHASING.priceLists);
  protected readonly recycleBin = PU_LINKS.recycleBin;
  protected readonly editing = signal(false);
  protected readonly current = signal<VendorPriceDto | null>(null);
  protected readonly prices = computed(() => this.session.can(SENSITIVE.viewPurchasePrice));
  protected readonly canWrite = computed(() => this.prices() && this.session.canAny([`${PURCHASING.priceLists}.create`, `${PURCHASING.priceLists}.edit`], PURCHASING_MODULE));
  protected readonly baseCurrency = computed(() => this.context.company()?.baseCurrency ?? 'EGP');

  protected readonly list = listSource<PriceRow>('pu.priceLists', {
    columns: {
      partnerId: { value: (r) => this.names.partner(r.partnerId), mobile: 'subtitle' },
      itemId: { value: (r) => this.names.item(r.itemId), mobile: 'title' },
      unitId: { value: (r) => this.names.unit(r.itemId, r.unitId) },
      unitPrice: { mobile: 'meta' },
      validFrom: { mobile: 'meta' },
      vendorItemCode: { ltr: true },
    },
  });

  protected readonly rowActions = (row: PriceRow): MenuItem[] => {
    const items: MenuItem[] = [];
    if (this.session.can(`${PURCHASING.priceLists}.edit`, PURCHASING_MODULE)) {
      items.push({ label: this.i18n.t('common.edit'), icon: 'pencil', command: () => void this.edit(row) });
      items.push({ separator: true });
      items.push({ label: this.i18n.t('common.delete'), icon: 'trash', danger: true, command: () => void this.remove(row) });
    }
    return items;
  };

  constructor() {
    void this.list.load();
  }

  protected create(): void {
    this.current.set(null);
    this.editing.set(true);
  }

  protected async edit(row: PriceRow): Promise<void> {
    if (!this.canWrite()) return;
    try {
      this.current.set(await this.api.vendorPrice(row.id));
      this.editing.set(true);
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  private async remove(row: PriceRow): Promise<void> {
    const ok = await this.confirm.ask({
      titleKey: 'purchasing.priceLists.deleteTitle',
      messageKey: 'purchasing.priceLists.deleteText',
      params: { item: this.names.item(row.itemId), vendor: this.names.partner(row.partnerId) },
      acceptKey: 'common.delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await this.api.deleteVendorPrice(row.id);
      this.notify.success('purchasing.priceLists.deleted');
      await this.list.reload();
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
