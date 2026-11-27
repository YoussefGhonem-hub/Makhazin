import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { I18n } from '../../../core/i18n/i18n.service';
import { DigitsPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { CanDirective } from '../../../core/session/can.directive';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import { listSource } from '../../../shared/data-grid/list-source';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { EntrySources } from '../../accounting/common/entry-sources';

interface EntryRow {
  id: string;
  date: string;
  branchId: string;
  direction: string;
  kind: string;
  sourceType: string;
  sourceId: string;
  sourceNumber: string | null;
  partyName: string | null;
  code: string;
  isReversal: boolean;
}

/**
 * The tax register (P8, ADR 0009 §4): every tax line of every posted document as it was recorded —
 * party, code, rate, base and tax in both currencies — append-only. A row opens its document.
 */
@Component({
  selector: 'mk-tax-register-page',
  imports: [RouterLink, TranslatePipe, DigitsPipe, CanDirective, DataGrid, GridCell, MkButton, Badge, Icon, Page],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'tax.register.title' | t" [subtitle]="'tax.register.hint' | t" width="wide">
      <a mkActions *mkCan="'tax.reports.view'; module: 'tax'" mkButton="outlined" routerLink="/tax/reports/vat-return"><mk-icon name="file-check" />{{ 'tax.vat.title' | t }}</a>
      <mk-data-grid gridId="tax.entries" [source]="list" [emptyTitle]="'tax.register.emptyTitle' | t" [emptyMessage]="'tax.register.emptyText' | t" (rowClick)="open($event)">
        <ng-template mkCell="sourceNumber" let-row>
          <span class="source">{{ sources.name($any(row).sourceType) }} <bdi dir="ltr">{{ $any(row).sourceNumber ?? '' | mkDigits }}</bdi></span>
          @if ($any(row).isReversal) {
            <mk-badge>{{ 'tax.register.reversal' | t }}</mk-badge>
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `.source { margin-inline-end: 6px; }`,
})
export class RegisterPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  protected readonly sources = inject(EntrySources);

  protected readonly list = listSource<EntryRow>('tax.entries', {
    columns: {
      date: { width: '120px', mobile: 'meta' },
      branchId: { value: (r) => this.branchName(r.branchId) },
      sourceNumber: { type: 'custom', mobile: 'title' },
      partyName: { mobile: 'subtitle' },
      code: { ltr: true, width: '120px' },
      taxAmountBase: { mobile: 'meta' },
    },
  });

  constructor() {
    void this.list.load();
  }

  private branchName(id: string): string {
    const branch = this.branches.branches().find((b) => b.id === id);
    return branch ? this.i18n.name(branch) : '';
  }

  protected open(row: EntryRow): void {
    const route = this.sources.route(row.sourceType, row.sourceId);
    if (route) void this.router.navigateByUrl(route);
  }
}
