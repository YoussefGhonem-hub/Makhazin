import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { CanDirective } from '../../core/session/can.directive';
import { BranchContext } from '../../core/session/branch-context.service';
import { SessionService } from '../../core/session/session.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import { listSource } from '../../shared/data-grid/list-source';
import { displayNumber } from '../../shared/document/lifecycle';
import { MkButton } from '../../shared/ui/button';
import { LIFECYCLE_TONES, StatusChip } from '../../shared/ui/chips';
import { Icon } from '../../shared/ui/icon/icon';
import { Page } from '../../shared/ui/page';

interface RequestRow {
  id: string;
  number: string | null;
  draftReference: string;
  status: string;
  documentDate: string;
  branchId: string;
  partnerName: string;
  totalAmount: number;
}

/**
 * The sample requests list on the list engine (`samples.requests`): search, filters, saved
 * filters, group by status or date, the custom fields, Excel / PDF export, and New.
 */
@Component({
  selector: 'mk-sample-requests-page',
  imports: [TranslatePipe, RouterLink, CanDirective, DataGrid, GridCell, MkButton, StatusChip, Icon, Page],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'nav.sampleRequests' | t" width="wide">
      <a *mkCan="'samples.requests.create'" mkActions mkButton="filled" routerLink="/samples/requests/new"><mk-icon name="plus" />{{ 'samples.new' | t }}</a>
      <mk-data-grid
        gridId="samples.requests"
        [source]="list"
        [emptyTitle]="'samples.emptyTitle' | t"
        [emptyMessage]="'samples.emptyMessage' | t"
        [emptyActionLabel]="canCreate() ? ('samples.new' | t) : null"
        (emptyAction)="create()"
        (rowClick)="open($event)"
      >
        <ng-template mkCell="status" let-row>
          <mk-status-chip [tone]="tones[$any(row).status] ?? 'outline'">{{ 'document.status.' + $any(row).status | t }}</mk-status-chip>
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
})
export class SampleRequestsPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  private readonly session = inject(SessionService);

  protected readonly tones = LIFECYCLE_TONES;
  protected readonly list = listSource<RequestRow>('samples.requests', {
    columns: {
      number: { value: (r) => displayNumber(r), ltr: true, mobile: 'title' },
      status: { type: 'custom', mobile: 'status' },
      partnerName: { mobile: 'subtitle' },
      documentDate: { mobile: 'meta' },
      totalAmount: { mobile: 'meta' },
      branchId: { value: (r) => this.branchName(r.branchId) },
    },
  });
  protected readonly canCreate = computed(() => this.session.can('samples.requests.create', 'samples'));

  constructor() {
    void this.list.load();
  }

  private branchName(id: string): string {
    const branch = this.branches.branches().find((b) => b.id === id);
    return branch ? this.i18n.name(branch) : '';
  }

  protected open(row: RequestRow): void {
    void this.router.navigate(['/samples/requests', row.id]);
  }

  protected create(): void {
    void this.router.navigateByUrl('/samples/requests/new');
  }
}
