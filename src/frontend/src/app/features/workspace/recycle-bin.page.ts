import { ChangeDetectionStrategy, Component, OnInit, computed, inject } from '@angular/core';
import { WorkspaceApi } from '../../core/api/api-workspace';
import type { components } from '../../core/api/schema';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { LayoutService } from '../../core/theme/layout.service';
import { DatePipe, TranslatePipe } from '../../core/i18n/pipes';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { GridColumn } from '../../shared/data-grid/data-grid.types';
import { ConfirmService } from '../../shared/ui/confirm';
import type { MenuItem } from '../../shared/ui/menu';
import { Page } from '../../shared/ui/page';
import { loadable } from '../../shared/util/loadable';

export type RecycledItemDto = components['schemas']['RecycledItemDto'];

/**
 * The recycle bin (P4): records deleted in the last days, by type, with who deleted them and when
 * they go for good. Restore puts one back; Delete forever removes it now (after a confirmation).
 */
@Component({
  selector: 'mk-recycle-bin-page',
  imports: [TranslatePipe, DatePipe, Page, DataGrid, GridCell],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'nav.recycleBin' | t" [subtitle]="'recycleBin.hint' | t">
      <mk-data-grid
        gridId="recycle-bin"
        [rows]="items.value() ?? []"
        [columns]="columns()"
        [loading]="items.loading()"
        [error]="items.error()"
        [clickable]="layout.phone()"
        [rowActions]="actions"
        [emptyTitle]="'recycleBin.empty' | t"
        [emptyMessage]="'recycleBin.emptyHint' | t"
        (retry)="items.load()"
      >
        <ng-template mkCell="title" let-row>
          <span class="title" dir="auto">{{ $any(row).title }}</span>
        </ng-template>
        <ng-template mkCell="purgeAt" let-row>
          <span class="purge">{{ 'recycleBin.purgeOn' | t: { date: ($any(row).purgeAt | mkDate) } }}</span>
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `
    .title { font-weight: 500; }
    .purge { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
  `,
})
export class RecycleBinPage implements OnInit {
  private readonly api = inject(WorkspaceApi);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  /**
   * Rows open nothing; but on phones a card that is not clickable is drawn disabled and its actions
   * button with it (shared data grid), so there the cards stay "clickable" (a tap does nothing).
   */
  protected readonly layout = inject(LayoutService);

  protected readonly items = loadable(() => this.api.recycleBin());

  /** The record types present, for the type filter. */
  private readonly types = computed(() => {
    const seen = new Map<string, RecycledItemDto>();
    for (const item of this.items.value() ?? []) if (!seen.has(item.entityType)) seen.set(item.entityType, item);
    return [...seen.values()];
  });

  protected readonly columns = computed<GridColumn<RecycledItemDto>[]>(() => [
    { field: 'title', headerKey: 'recycleBin.item', mobile: 'title', filter: 'text' },
    {
      field: 'entityType',
      headerKey: 'recycleBin.type',
      groupable: true,
      filter: 'select',
      mobile: 'subtitle',
      options: this.types().map((t) => ({ value: t.entityType, label: this.i18n.name({ nameAr: t.typeNameAr, nameEn: t.typeNameEn }) })),
    },
    { field: 'deletedByName', headerKey: 'recycleBin.deletedBy', mobile: 'meta', filter: 'text' },
    { field: 'deletedAt', headerKey: 'recycleBin.deletedAt', type: 'datetime', width: '190px', mobile: 'meta', filter: 'date' },
    { field: 'purgeAt', headerKey: 'recycleBin.purgeAt', type: 'custom', width: '190px', mobile: 'meta' },
  ]);

  protected readonly actions = (item: RecycledItemDto): MenuItem[] => [
    { label: this.i18n.t('recycleBin.restore'), icon: 'restore', command: () => void this.restore(item) },
    { separator: true },
    { label: this.i18n.t('recycleBin.purge'), icon: 'trash', danger: true, command: () => void this.purge(item) },
  ];

  ngOnInit(): void {
    void this.items.load();
  }

  private remove(item: RecycledItemDto): void {
    this.items.update((list) => list.filter((i) => !(i.id === item.id && i.entityType === item.entityType)));
  }

  protected async restore(item: RecycledItemDto): Promise<void> {
    try {
      await this.api.restore(item.entityType, item.id);
      this.remove(item);
      this.notify.success('recycleBin.restored', { title: item.title });
    } catch (error) {
      this.notify.error(error);
    }
  }

  protected async purge(item: RecycledItemDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'recycleBin.purgeTitle', messageKey: 'recycleBin.purgeMessage', params: { title: item.title }, acceptKey: 'recycleBin.purge', danger: true });
    if (!ok) return;
    try {
      await this.api.purge(item.entityType, item.id);
      this.remove(item);
      this.notify.success('recycleBin.purged', { title: item.title });
    } catch (error) {
      this.notify.error(error);
    }
  }
}
