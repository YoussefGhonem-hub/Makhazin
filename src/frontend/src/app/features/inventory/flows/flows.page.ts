import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import type { ListFilter } from '../../../core/api/api-types';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import { DocumentTypes } from '../../../shared/document/document-types';
import { StatusChip, StatusTone } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { MkSelect } from '../../../shared/ui/select';
import { MK_TABS } from '../../../shared/ui/tabs';
import { anyOf, eq, invList } from '../shared/inv-list';
import { InvNames } from '../shared/inv-names';

interface FlowRow {
  id: string;
  number: string;
  direction: 'Inbound' | 'Outbound';
  status: string;
  steps: number;
  sourceType: string;
  sourceNumber: string | null;
  scheduledDate: string | null;
}

type FlowTab = 'receipts' | 'deliveries' | 'done';
export const FLOW_TONES: Record<string, StatusTone> = { Open: 'outline', InProgress: 'tertiary', Done: 'primary', Cancelled: 'error' };

/** What each tab of the queue asks the server for. Pure. */
export function flowFilters(tab: FlowTab, warehouseId: string | null): ListFilter[] {
  const filters: ListFilter[] = tab === 'done' ? [anyOf('status', ['Done', 'Cancelled'])] : [eq('direction', tab === 'receipts' ? 'Inbound' : 'Outbound'), anyOf('status', ['Open', 'InProgress'])];
  return warehouseId ? [...filters, eq('warehouseId', warehouseId)] : filters;
}

/**
 * The storekeeper's queue (P10, SPEC §5.2): the receipts and deliveries waiting in the user's warehouses, oldest first, and what is done.
 * Cards on a phone, the list on a desk; a task opens its step screen.
 */
@Component({
  selector: 'mk-inv-flows-page',
  imports: [TranslatePipe, Page, DataGrid, GridCell, StatusChip, Icon, MkSelect, MK_TABS],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'inventory.flows.title' | t" [subtitle]="'inventory.flows.hint' | t" width="wide">
      @if (warehouseOptions().length > 2) {
        <mk-select mkActions class="warehouse" inputId="flows-warehouse" [options]="warehouseOptions()" [value]="warehouseId()" (valueChange)="warehouseId.set($any($event))" [ariaLabel]="'inventory.fields.warehouse' | t" filter />
      }
      <mk-tabs [value]="current()" (valueChange)="select($any($event))">
        <mk-tab-list [ariaLabel]="'inventory.flows.title' | t">
          <mk-tab value="receipts">{{ 'inventory.flows.receipts' | t }}</mk-tab>
          <mk-tab value="deliveries">{{ 'inventory.flows.deliveries' | t }}</mk-tab>
          <mk-tab value="done">{{ 'inventory.flows.done' | t }}</mk-tab>
        </mk-tab-list>
      </mk-tabs>
      <mk-data-grid
        gridId="inv.flows"
        [source]="list"
        [emptyTitle]="(current() === 'done' ? 'inventory.flows.noneDone' : 'inventory.flows.none') | t"
        [emptyMessage]="'inventory.flows.noneHint' | t"
        (rowClick)="open($event)"
      >
        <ng-template mkCell="number" let-row>
          <span class="number"><mk-icon [name]="$any(row).direction === 'Inbound' ? 'arrow-down-to-line' : 'arrow-up-from-line'" [size]="18" /><bdi dir="ltr">{{ $any(row).number }}</bdi></span>
        </ng-template>
        <ng-template mkCell="status" let-row>
          <mk-status-chip [tone]="tones[$any(row).status] ?? 'outline'">{{ 'inventory.flows.statuses.' + $any(row).status | t }}</mk-status-chip>
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `
    .warehouse { min-inline-size: 220px; }
    mk-tabs { margin-block-end: 12px; }
    .number { display: inline-flex; align-items: center; gap: 8px; font-weight: 600; }
  `,
})
export class FlowsPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly types = inject(DocumentTypes);
  private readonly names = inject(InvNames);

  /** Query parameter: the tab. */
  readonly tab = input<FlowTab | null>(null);
  protected readonly tones = FLOW_TONES;
  protected readonly warehouseId = signal<string | null>(null);
  protected readonly current = computed<FlowTab>(() => (this.tab() === 'deliveries' || this.tab() === 'done' ? this.tab()! : 'receipts'));
  protected readonly warehouseOptions = computed(() => [
    { value: null as string | null, label: this.i18n.t('inventory.fields.allWarehouses') },
    ...this.names.warehouses().map((w) => ({ value: w.id as string | null, label: this.i18n.name(w), hint: w.code })),
  ]);
  private readonly filters = computed(() => flowFilters(this.current(), this.warehouseId()));

  protected readonly list = invList<FlowRow>('inv.flows', {
    fixed: this.filters,
    sort: { field: 'createdAt' },
    columns: {
      number: { type: 'custom', value: (r) => r.number, ltr: true, width: '170px', mobile: 'title' },
      direction: { hidden: true },
      status: { type: 'custom', width: '140px', mobile: 'status' },
      warehouseCode: { ltr: true, width: '130px', mobile: 'meta' },
      steps: { hidden: true },
      sourceType: { value: (r) => this.types.name(r.sourceType), width: '170px' },
      sourceNumber: { ltr: true, mobile: 'subtitle' },
      scheduledDate: { mobile: 'meta' },
      lineCount: { width: '90px', mobile: 'meta' },
    },
  });
  private ready = false;

  constructor() {
    void this.types.load().catch(() => undefined);
    void this.names.loadWarehouses();
    void this.list.load().then(() => (this.ready = true));
    effect(() => {
      this.filters();
      untracked(() => {
        if (this.ready) void this.list.refilter();
      });
    });
  }

  protected select(tab: FlowTab): void {
    void this.router.navigate([], { queryParams: { tab: tab === 'receipts' ? null : tab }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected open(row: FlowRow): void {
    void this.router.navigate(['/inventory/flows', row.id]);
  }
}
