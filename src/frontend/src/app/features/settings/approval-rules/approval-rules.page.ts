import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApprovalRulesApi } from '../../../core/api/api-documents';
import { SettingsLookups } from '../../../core/api/api-settings';
import type { ApprovalRuleDto } from '../../../core/api/api-types';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { MkSelect } from '../../../shared/ui/select';
import { loadable } from '../../../shared/util/loadable';
import { conditionText } from './rule-text';

/** Settings → Approval rules (P3): which documents need approval, when, and by whom. */
@Component({
  selector: 'mk-approval-rules-page',
  imports: [RouterLink, TranslatePipe, CanDirective, Page, DataGrid, GridCell, Badge, Icon, MkSelect],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'nav.approvalRules' | t" [subtitle]="'rules.hint' | t">
      <a mkActions *mkCan="'core.approvalRules.create'" class="mk-btn mk-btn--filled" routerLink="/settings/approval-rules/new">
        <mk-icon name="plus" [size]="18" />{{ 'rules.new' | t }}
      </a>
      <mk-data-grid
        gridId="approval-rules"
        [rows]="rules.value() ?? []"
        [columns]="columns()"
        [loading]="rules.loading()"
        [error]="rules.error()"
        [emptyTitle]="'rules.empty' | t"
        [emptyMessage]="'rules.emptyHint' | t"
        (retry)="rules.load()"
        (rowClick)="open($event)"
      >
        <mk-select
          mkGridActions
          class="type-filter"
          [options]="typeOptions()"
          [value]="documentType()"
          (valueChange)="filter($any($event))"
          [ariaLabel]="'rules.documentType' | t"
        />
        <ng-template mkCell="name" let-row>
          <span class="name">
            <span dir="auto">{{ name(row) }}</span>
            @if ($any(row).seedKey) {
              <mk-badge tone="info" [attr.title]="'access.rules.seededHint' | t">{{ 'access.rules.seeded' | t }}</mk-badge>
            }
          </span>
        </ng-template>
        <ng-template mkCell="isActive" let-row>
          @if ($any(row).isActive) {
            <mk-badge tone="success">{{ 'common.active' | t }}</mk-badge>
          } @else {
            <mk-badge>{{ 'common.inactive' | t }}</mk-badge>
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `.type-filter { min-inline-size: 200px; } .name { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; font-weight: 500; }`,
})
export class ApprovalRulesPage implements OnInit {
  private readonly api = inject(ApprovalRulesApi);
  protected readonly lookups = inject(SettingsLookups);
  private readonly i18n = inject(I18n);
  private readonly router = inject(Router);

  protected readonly documentType = signal<string | null>(null);
  protected readonly rules = loadable(() => this.api.list(this.documentType()));

  protected readonly typeOptions = computed(() => [{ value: null, label: this.i18n.t('rules.allTypes') }, ...this.lookups.documentTypeOptions()]);

  protected readonly columns = computed<GridColumn<ApprovalRuleDto>[]>(() => [
    { field: 'name', headerKey: 'rules.name', value: (r) => this.i18n.name(r), mobile: 'title', filter: 'text' },
    { field: 'documentTypeKey', headerKey: 'rules.documentType', value: (r) => this.i18n.name(this.lookups.documentType(r.documentTypeKey)) || r.documentTypeKey, mobile: 'subtitle', groupable: true },
    {
      field: 'conditions',
      headerKey: 'rules.when',
      value: (r) => (r.conditions.length ? r.conditions.map((c) => conditionText(this.i18n, c)).join(' · ') : this.i18n.t('rules.always')),
      mobile: 'meta',
      sortable: false,
    },
    { field: 'steps', headerKey: 'rules.steps', value: (r) => this.i18n.t('rules.stepCount', { count: r.steps.length }), mobile: 'meta', sortable: false },
    { field: 'scope', headerKey: 'rules.scope', value: (r) => [this.lookups.companyName(r.companyId), this.lookups.branchName(r.branchId)].filter(Boolean).join(' · ') || this.i18n.t('series.everywhere'), mobile: 'none' },
    { field: 'priority', headerKey: 'rules.priority', type: 'number', width: '110px', mobile: 'none' },
    { field: 'isActive', headerKey: 'common.status', width: '120px', mobile: 'status' },
  ]);

  async ngOnInit(): Promise<void> {
    await Promise.all([this.lookups.load(), this.rules.load()]);
  }

  protected name(rule: ApprovalRuleDto): string {
    return this.i18n.name(rule);
  }

  protected filter(type: string | null): void {
    this.documentType.set(type);
    void this.rules.load();
  }

  protected open(rule: ApprovalRuleDto): void {
    void this.router.navigate(['/settings/approval-rules', rule.id]);
  }
}
