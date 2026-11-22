import { ChangeDetectionStrategy, Component, OnInit, computed, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { PrintApi } from '../../../core/api/api-workspace';
import { SettingsLookups } from '../../../core/api/api-settings';
import type { PrintTemplateDto } from '../../../core/api/api-types';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { loadable } from '../../../shared/util/loadable';

/** Settings → Print templates (P4): the layouts documents print and email with. */
@Component({
  selector: 'mk-print-templates-page',
  imports: [RouterLink, TranslatePipe, CanDirective, Page, DataGrid, GridCell, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'nav.printTemplates' | t" [subtitle]="'print.hint' | t">
      <a mkActions *mkCan="'workspace.printTemplates.create'" class="mk-btn mk-btn--filled" routerLink="/settings/print-templates/new">
        <mk-icon name="plus" [size]="18" />{{ 'print.new' | t }}
      </a>
      <mk-data-grid
        gridId="print-templates"
        [rows]="templates.value() ?? []"
        [columns]="columns()"
        [loading]="templates.loading()"
        [error]="templates.error()"
        [emptyTitle]="'print.empty' | t"
        [savedFilters]="null"
        (retry)="templates.load()"
        (rowClick)="open($event)"
      >
        <ng-template mkCell="name" let-row>
          <span class="name">
            <span dir="auto">{{ $any(row).name }}</span>
            @if ($any(row).isDefault) {
              <mk-badge tone="info">{{ 'print.default' | t }}</mk-badge>
            }
          </span>
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `.name { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; font-weight: 500; }`,
})
export class PrintTemplatesPage implements OnInit {
  private readonly api = inject(PrintApi);
  private readonly lookups = inject(SettingsLookups);
  private readonly i18n = inject(I18n);
  private readonly router = inject(Router);

  protected readonly templates = loadable(() => this.api.templates());

  protected readonly columns = computed<GridColumn<PrintTemplateDto>[]>(() => [
    { field: 'name', headerKey: 'print.name', mobile: 'title', filter: 'text' },
    { field: 'documentTypeKey', headerKey: 'series.documentType', value: (t) => this.i18n.name(this.lookups.documentType(t.documentTypeKey)) || t.documentTypeKey, groupable: true, mobile: 'subtitle' },
    { field: 'paper', headerKey: 'print.paper', value: (t) => this.i18n.t(`print.papers.${t.paper}`), mobile: 'meta', width: '140px' },
    { field: 'language', headerKey: 'print.language', value: (t) => this.i18n.t(`print.languages.${t.language}`), mobile: 'meta', width: '160px' },
    { field: 'companyId', headerKey: 'series.company', value: (t) => this.lookups.companyName(t.companyId) || this.i18n.t('series.allCompanies'), mobile: 'none' },
  ]);

  async ngOnInit(): Promise<void> {
    await Promise.all([this.lookups.load(), this.templates.load()]);
  }

  protected open(template: PrintTemplateDto): void {
    void this.router.navigate(['/settings/print-templates', template.id]);
  }
}
