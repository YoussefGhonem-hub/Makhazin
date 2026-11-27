import { ChangeDetectionStrategy, Component, Injector, OnInit, computed, inject, input, runInInjectionContext } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { CanDirective } from '../../core/session/can.directive';
import { SessionService } from '../../core/session/session.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { GridColumn } from '../../shared/data-grid/data-grid.types';
import { listSource } from '../../shared/data-grid/list-source';
import { displayNumber } from '../../shared/document/lifecycle';
import { MkButton } from '../../shared/ui/button';
import { Badge, LIFECYCLE_TONES, StatusChip } from '../../shared/ui/chips';
import { Icon } from '../../shared/ui/icon/icon';
import { Page } from '../../shared/ui/page';
import { TREASURY_DOCUMENTS, TREASURY_MODULE } from './treasury.access';

export type DocumentsKind = keyof typeof TREASURY_DOCUMENTS;

interface Row {
  id: string;
  number: string | null;
  draftReference: string;
  status: string;
  branchId: string;
  method?: string;
  isReversal?: boolean;
  useInTransit?: boolean;
  received?: boolean;
}

/**
 * The list of one kind of treasury document — receipts, payments, expenses, transfers or custody settlements — on the
 * list engine (search, filters, saved filters, group-by, Excel and PDF), in the user's cash boxes and banks.
 */
@Component({
  selector: 'mk-treasury-documents-page',
  imports: [TranslatePipe, RouterLink, CanDirective, Page, DataGrid, GridCell, MkButton, StatusChip, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'treasury.lists.' + kind() + '.title' | t" [subtitle]="'treasury.lists.' + kind() + '.hint' | t" width="wide">
      <a *mkCan="config().resource + '.create'; module: MODULE" mkActions mkButton="filled" [routerLink]="[config().url, 'new']"><mk-icon name="plus" />{{ 'treasury.lists.' + kind() + '.new' | t }}</a>
      <mk-data-grid
        [gridId]="config().list"
        [source]="list"
        [emptyTitle]="'treasury.lists.' + kind() + '.empty' | t"
        [emptyMessage]="'treasury.lists.' + kind() + '.emptyHint' | t"
        [emptyActionLabel]="canCreate() ? ('treasury.lists.' + kind() + '.new' | t) : null"
        (emptyAction)="create()"
        (rowClick)="open($event)"
      >
        <ng-template mkCell="status" let-row>
          <mk-status-chip [tone]="tones[$any(row).status] ?? 'outline'">{{ 'document.status.' + $any(row).status | t }}</mk-status-chip>
        </ng-template>
        <ng-template mkCell="method" let-row>{{ 'treasury.methods.' + $any(row).method | t }}</ng-template>
        <ng-template mkCell="received" let-row>
          @if ($any(row).useInTransit) {
            <mk-badge [tone]="$any(row).received ? 'success' : 'warning'">{{ ($any(row).received ? 'treasury.transfer.arrived' : 'treasury.transfer.inTransit') | t }}</mk-badge>
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
})
export class TreasuryDocumentsPage implements OnInit {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly injector = inject(Injector);

  /** Route data: which list. */
  readonly kind = input.required<DocumentsKind>();

  protected readonly MODULE = TREASURY_MODULE;
  protected readonly tones = LIFECYCLE_TONES;
  protected readonly config = computed(() => TREASURY_DOCUMENTS[this.kind()]);
  protected readonly canCreate = computed(() => this.session.can(`${this.config().resource}.create`, TREASURY_MODULE));

  // The list key comes from the route's data, so the source is made once the input is set (not while rendering).
  private source: ReturnType<typeof listSource<Row>> | null = null;
  protected get list() {
    return this.source!;
  }

  ngOnInit(): void {
    this.source = this.makeSource();
  }

  private makeSource() {
    const columns: Record<string, Partial<GridColumn<Row>>> = {
      number: { value: (r) => displayNumber(r), ltr: true, mobile: 'title' },
      status: { type: 'custom', mobile: 'status', width: '140px' },
      documentDate: { mobile: 'meta' },
      amount: { mobile: 'meta' },
      partyName: { mobile: 'subtitle' },
      custodianName: { mobile: 'subtitle' },
      fromAccount: { mobile: 'subtitle' },
      method: { type: 'custom' },
      received: { type: 'custom', width: '130px' },
      currencyCode: { ltr: true, width: '90px' },
      branchId: { value: (r) => this.i18n.name(this.branches.branches().find((b) => b.id === r.branchId)) },
    };
    const source = runInInjectionContext(this.injector, () => listSource<Row>(this.config().list, { columns }));
    void source.load();
    return source;
  }

  protected open(row: Row): void {
    void this.router.navigate([this.config().url, row.id]);
  }

  protected create(): void {
    void this.router.navigate([this.config().url, 'new']);
  }
}
