import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { CanDirective } from '../../../core/session/can.directive';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import { listSource } from '../../../shared/data-grid/list-source';
import { displayNumber } from '../../../shared/document/lifecycle';
import { MkButton } from '../../../shared/ui/button';
import { Badge, LIFECYCLE_TONES, StatusChip } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { ACCOUNTING, ACCOUNTING_MODULE } from '../accounting.access';

export interface JournalRow {
  id: string;
  number: string | null;
  draftReference: string;
  status: string;
  documentDate: string;
  branchId: string;
  kind: string;
  description: string | null;
  totalDebit: number;
  autoReverse: boolean;
  recurringEntryId: string | null;
}

/** The manual journals on the list engine (`gl.journals`): search, filters, group-by, Excel / PDF, New. */
@Component({
  selector: 'mk-journals-page',
  imports: [RouterLink, TranslatePipe, CanDirective, DataGrid, GridCell, MkButton, Badge, StatusChip, Icon, Page],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'accounting.journals.title' | t" [subtitle]="'accounting.journals.hint' | t" width="wide">
      <ng-container mkActions>
        <a *mkCan="perm(R.journals, 'view'); module: M" mkButton="outlined" routerLink="/accounting/recurring"><mk-icon name="history" />{{ 'accounting.recurring.title' | t }}</a>
        <a *mkCan="perm(R.journals, 'create'); module: M" mkButton="filled" routerLink="/accounting/journals/new"><mk-icon name="plus" />{{ 'accounting.journals.new' | t }}</a>
      </ng-container>
      <mk-data-grid
        gridId="gl.journals"
        [source]="list"
        [emptyTitle]="'accounting.journals.emptyTitle' | t"
        [emptyMessage]="'accounting.journals.emptyMessage' | t"
        [emptyActionLabel]="canCreate() ? ('accounting.journals.new' | t) : null"
        (emptyAction)="create()"
        (rowClick)="open($event.id)"
      >
        <ng-template mkCell="status" let-row>
          <mk-status-chip [tone]="tones[$any(row).status] ?? 'outline'">{{ 'document.status.' + $any(row).status | t }}</mk-status-chip>
        </ng-template>
        <ng-template mkCell="kind" let-row>
          @if ($any(row).kind === 'Opening') {
            <mk-badge tone="info">{{ 'accounting.entryKind.Opening' | t }}</mk-badge>
          } @else if ($any(row).autoReverse) {
            <mk-badge>{{ 'accounting.journals.autoReverseShort' | t }}</mk-badge>
          } @else if ($any(row).recurringEntryId) {
            <mk-badge>{{ 'accounting.journals.recurringShort' | t }}</mk-badge>
          } @else {
            {{ 'accounting.entryKind.Standard' | t }}
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
})
export class JournalsPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  private readonly session = inject(SessionService);

  protected readonly perm = perm;
  protected readonly R = ACCOUNTING;
  protected readonly M = ACCOUNTING_MODULE;
  protected readonly tones = LIFECYCLE_TONES;
  protected readonly canCreate = computed(() => this.session.can(perm(ACCOUNTING.journals, 'create'), ACCOUNTING_MODULE));
  protected readonly list = listSource<JournalRow>('gl.journals', {
    columns: {
      number: { value: (r) => displayNumber(r), ltr: true, width: '150px', mobile: 'title' },
      status: { type: 'custom', width: '130px', mobile: 'status' },
      documentDate: { width: '120px', mobile: 'meta' },
      kind: { type: 'custom', width: '130px' },
      description: { mobile: 'subtitle' },
      totalDebit: { mobile: 'meta' },
      branchId: { value: (r) => this.branchName(r.branchId) },
    },
  });

  constructor() {
    void this.list.load();
  }

  private branchName(id: string): string {
    const branch = this.branches.branches().find((b) => b.id === id);
    return branch ? this.i18n.name(branch) : '';
  }

  protected open(id: string): void {
    void this.router.navigate(['/accounting/journals', id]);
  }

  protected create(): void {
    void this.router.navigateByUrl('/accounting/journals/new');
  }
}
