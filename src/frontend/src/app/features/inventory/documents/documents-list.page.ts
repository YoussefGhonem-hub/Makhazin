import { ChangeDetectionStrategy, Component, Injector, OnInit, computed, inject, input, runInInjectionContext, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { displayNumber } from '../../../shared/document/lifecycle';
import { MkButton } from '../../../shared/ui/button';
import { Badge, LIFECYCLE_TONES, StatusChip, StatusTone } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { SkeletonList } from '../../../shared/ui/skeleton';
import { INVENTORY_MODULE } from '../inventory.access';
import { ImportDialog } from '../shared/import-dialog';
import { InvList, invList } from '../shared/inv-list';

/** One document list: its list key, where its documents live, and who may add one. */
export interface DocumentListConfig {
  list: string;
  path: string;
  resource: string;
  titleKey: string;
  newKey: string;
  emptyKey: string;
  emptyHintKey: string;
  /** An import that creates documents of this list. */
  importKey?: string;
}

interface DocumentRow {
  id: string;
  number: string | null;
  draftReference: string;
  status: string;
  stage?: string;
  branchId?: string;
  closed?: boolean;
  useInTransit?: boolean;
  isBlind?: boolean;
}

const STAGE_TONES: Record<string, StatusTone> = { Planned: 'outline', Counting: 'tertiary', Counted: 'secondary' };

/**
 * The list of one kind of inventory document (opening stock, scrap, internal issue, transfers, transfer requests, counts), newest first, on
 * the list engine: search, filters, saved filters, group-by, custom fields, Excel and PDF.
 */
@Component({
  selector: 'mk-inv-documents-list-page',
  imports: [RouterLink, TranslatePipe, Page, DataGrid, GridCell, MkButton, StatusChip, Badge, Icon, SkeletonList, ImportDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="config().titleKey | t" width="wide">
      <ng-container mkActions>
        @if (config().importKey && canCreate()) {
          <button type="button" mkButton="outlined" (click)="importing.set(true)"><mk-icon name="file-up" />{{ 'inventory.imports.open' | t }}</button>
        }
        @if (canCreate()) {
          <a mkButton="filled" [routerLink]="config().path + '/new'"><mk-icon name="plus" />{{ config().newKey | t }}</a>
        }
      </ng-container>
      @if (list(); as source) {
        <mk-data-grid
          [gridId]="config().list"
          [source]="source"
          [emptyTitle]="config().emptyKey | t"
          [emptyMessage]="config().emptyHintKey | t"
          [emptyActionLabel]="canCreate() ? (config().newKey | t) : null"
          (emptyAction)="create()"
          (rowClick)="open($event)"
        >
          <ng-template mkCell="status" let-row>
            <mk-status-chip [tone]="tones[$any(row).status] ?? 'outline'">{{ 'document.status.' + $any(row).status | t }}</mk-status-chip>
          </ng-template>
          <ng-template mkCell="stage" let-row>
            <mk-status-chip [tone]="stageTones[$any(row).stage] ?? 'outline'">{{ 'inventory.counts.stages.' + $any(row).stage | t }}</mk-status-chip>
          </ng-template>
          <ng-template mkCell="closed" let-row>
            @if ($any(row).status === 'Posted') {
              <mk-badge [tone]="$any(row).closed ? 'success' : 'warning'">{{ ($any(row).closed ? 'inventory.transfers.arrived' : 'inventory.transfers.onTheWay') | t }}</mk-badge>
            }
          </ng-template>
          <ng-template mkCell="isBlind" let-row>
            @if ($any(row).isBlind) {
              <mk-badge>{{ 'inventory.counts.blind' | t }}</mk-badge>
            }
          </ng-template>
        </mk-data-grid>
      } @else {
        <mk-skeleton-list [count]="6" />
      }
    </mk-page>
    @if (config().importKey; as key) {
      <mk-inv-import-dialog [(visible)]="importing" [importKey]="key" />
    }
  `,
})
export class DocumentsListPage implements OnInit {
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);

  readonly config = input.required<DocumentListConfig>();
  protected readonly tones = LIFECYCLE_TONES;
  protected readonly stageTones = STAGE_TONES;
  protected readonly importing = signal(false);
  protected readonly list = signal<InvList<DocumentRow> | null>(null);
  protected readonly canCreate = computed(() => this.session.can(`${this.config().resource}.create`, INVENTORY_MODULE));

  ngOnInit(): void {
    const columns: Record<string, Partial<GridColumn<DocumentRow>>> = {
      number: { value: (r) => displayNumber(r), ltr: true, width: '150px', mobile: 'title' },
      status: { type: 'custom', width: '150px', mobile: 'status' },
      stage: { type: 'custom', width: '120px', mobile: 'meta' },
      documentDate: { mobile: 'meta', width: '130px' },
      neededBy: { width: '130px' },
      warehouseCode: { mobile: 'subtitle', ltr: true },
      fromWarehouseCode: { mobile: 'subtitle', ltr: true },
      toWarehouseCode: { mobile: 'subtitle', ltr: true },
      branchId: { value: (r) => this.i18n.name(this.branches.branches().find((b) => b.id === r.branchId)) },
      closed: { type: 'custom', width: '130px' },
      useInTransit: { type: 'boolean', hidden: true },
      isBlind: { type: 'custom', width: '110px' },
      totalQuantity: { width: '120px' },
    };
    const source = runInInjectionContext(this.injector, () => invList<DocumentRow>(this.config().list, { columns, sort: { field: 'documentDate', desc: true } }));
    this.list.set(source);
    void source.load();
  }

  protected open(row: DocumentRow): void {
    void this.router.navigate([this.config().path, row.id]);
  }

  protected create(): void {
    void this.router.navigateByUrl(this.config().path + '/new');
  }
}
