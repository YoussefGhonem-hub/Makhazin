import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { ItemDto } from '../../../core/api/api-inventory.types';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import { Lookups } from '../../../shared/lookups/lookups';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Icon } from '../../../shared/ui/icon/icon';
import { MenuItem, MkMenuButton } from '../../../shared/ui/menu';
import { Page } from '../../../shared/ui/page';
import { INVENTORY_MODULE } from '../inventory.access';
import { invList } from '../shared/inv-list';
import { saveBodyOf } from './item-body';

interface ItemRow {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  isActive: boolean;
  isTemplate: boolean;
  purchaseBlocked: boolean;
  salesBlocked: boolean;
  categoryName: string | null;
  categoryNameEn: string | null;
  groupName: string | null;
  groupNameEn: string | null;
  brandName: string | null;
  brandNameEn: string | null;
  onHand: number;
}

/**
 * The items (P9, SPEC §5.1) on the list engine: search by code, name or barcode, filters, custom fields, Excel and PDF. Chosen items can
 * get their labels printed, or an in-store barcode when they have none.
 */
@Component({
  selector: 'mk-inv-items-page',
  imports: [RouterLink, TranslatePipe, CanDirective, Page, DataGrid, GridCell, MkButton, MkMenuButton, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'inventory.items.title' | t" width="wide">
      <ng-container mkActions>
        <a *mkCan="'inv.items.create'; module: module" mkButton="outlined" routerLink="/imports/inv.items"><mk-icon name="file-up" />{{ 'inventory.imports.open' | t }}</a>
        <a *mkCan="'inv.items.create'; module: module" mkButton="filled" routerLink="/inventory/items/new"><mk-icon name="plus" />{{ 'inventory.items.new' | t }}</a>
      </ng-container>
      <mk-data-grid
        gridId="inv.items"
        [source]="list"
        selectable
        [(selection)]="selection"
        [rowActions]="rowActions"
        [emptyTitle]="'inventory.items.empty' | t"
        [emptyMessage]="'inventory.items.emptyHint' | t"
        [emptyActionLabel]="canCreate() ? ('inventory.items.new' | t) : null"
        stickyFirstColumn
        (emptyAction)="create()"
        (rowClick)="open($event)"
      >
        @if (selection().length && bulk().length) {
          <mk-menu-button mkGridActions [items]="bulk()" [text]="'inventory.items.selected' | t: { count: selection().length }" [label]="'inventory.items.selected' | t: { count: selection().length }" />
        }
        <ng-template mkCell="isActive" let-row>
          <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
        </ng-template>
        <ng-template mkCell="nameAr" let-row>
          <span class="name" dir="auto">{{ $any(row).nameAr }}</span>
          @if ($any(row).isTemplate) {
            <mk-badge tone="info">{{ 'inventory.items.template' | t }}</mk-badge>
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `.name { margin-inline-end: 6px; font-weight: 500; }`,
})
export class ItemsPage {
  private readonly api = inject(InventoryApi);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  private readonly lookups = inject(Lookups);

  protected readonly module = INVENTORY_MODULE;
  protected readonly selection = signal<ItemRow[]>([]);
  protected readonly canCreate = computed(() => this.session.can('inv.items.create', INVENTORY_MODULE));
  private readonly canEdit = computed(() => this.session.can('inv.items.edit', INVENTORY_MODULE));
  private readonly canLabel = computed(() => this.session.can('inv.labels.print', INVENTORY_MODULE));

  protected readonly list = invList<ItemRow>('inv.items', {
    columns: {
      code: { ltr: true, width: '140px', mobile: 'meta' },
      nameAr: { type: 'custom', value: (r) => r.nameAr, mobile: 'title' },
      nameEn: { mobile: 'subtitle' },
      categoryName: { value: (r) => this.either(r.categoryName, r.categoryNameEn) },
      groupName: { value: (r) => this.either(r.groupName, r.groupNameEn) },
      brandName: { value: (r) => this.either(r.brandName, r.brandNameEn) },
      unitCode: { ltr: true, width: '90px', mobile: 'meta' },
      barcode: { ltr: true, width: '160px' },
      onHand: { width: '110px', mobile: 'meta' },
      isActive: { type: 'custom', width: '110px', mobile: 'status' },
    },
  });

  constructor() {
    void this.list.load();
  }

  private either(ar: string | null, en: string | null): string {
    return (this.i18n.locale() === 'ar' ? (ar ?? en) : (en ?? ar)) ?? '';
  }

  protected open(row: ItemRow): void {
    void this.router.navigate(['/inventory/items', row.id]);
  }

  protected create(): void {
    void this.router.navigateByUrl('/inventory/items/new');
  }

  protected readonly rowActions = (row: ItemRow): MenuItem[] => {
    const t = (key: string) => this.i18n.t(key);
    const items: MenuItem[] = [{ label: t('inventory.items.open'), icon: 'eye', command: () => this.open(row) }];
    if (this.canEdit()) items.push({ label: t('common.edit'), icon: 'pencil', routerLink: ['/inventory/items', row.id, 'edit'] });
    if (this.canCreate()) items.push({ label: t('inventory.items.duplicate'), icon: 'copy', command: () => void this.router.navigate(['/inventory/items/new'], { queryParams: { from: row.id } }) });
    if (this.canLabel() && !row.isTemplate) items.push({ label: t('inventory.labels.print'), icon: 'tags', command: () => this.label([row]) });
    if (this.canEdit()) {
      items.push({ separator: true });
      items.push({ label: t(row.isActive ? 'inventory.items.deactivate' : 'inventory.items.activate'), icon: row.isActive ? 'ban' : 'check-circle', danger: row.isActive, command: () => void this.toggle(row) });
      items.push({ label: t('common.delete'), icon: 'trash', danger: true, command: () => void this.remove(row) });
    }
    return items;
  };

  protected readonly bulk = computed<MenuItem[]>(() => {
    this.i18n.locale();
    const items: MenuItem[] = [];
    if (this.canLabel()) items.push({ label: this.i18n.t('inventory.labels.print'), icon: 'tags', command: () => this.label(this.selection()) });
    if (this.canEdit()) items.push({ label: this.i18n.t('inventory.items.generateBarcodes'), icon: 'barcode', command: () => void this.generate() });
    return items;
  });

  private label(rows: readonly ItemRow[]): void {
    void this.router.navigate(['/inventory/labels'], { queryParams: { items: rows.map((r) => r.id).join(',') } });
  }

  private async generate(): Promise<void> {
    try {
      const made = await this.api.generateBarcodes(this.selection().map((r) => r.id), false);
      this.notify.success('inventory.items.barcodesMade', { count: made.length });
      this.selection.set([]);
      this.lookups.invalidate('items');
      await this.list.reload();
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  private async toggle(row: ItemRow): Promise<void> {
    try {
      const item: ItemDto = await this.api.item(row.id);
      await this.api.updateItem(row.id, { ...saveBodyOf(item), isActive: !item.isActive });
      this.lookups.invalidate('items');
      this.notify.success(row.isActive ? 'inventory.items.deactivated' : 'inventory.items.activated', { code: row.code });
      await this.list.reload();
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  private async remove(row: ItemRow): Promise<void> {
    if (!(await this.confirm.ask({ titleKey: 'inventory.items.deleteTitle', messageKey: 'inventory.items.deleteMessage', params: { code: row.code }, acceptKey: 'common.delete', danger: true }))) return;
    try {
      await this.api.deleteItem(row.id);
      this.lookups.invalidate('items');
      this.notify.success('inventory.items.deleted', { code: row.code });
      await this.list.reload();
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
