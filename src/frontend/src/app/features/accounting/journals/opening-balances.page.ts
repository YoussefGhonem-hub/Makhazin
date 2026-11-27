import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AccountingApi } from '../../../core/api/api-accounting';
import type { PostingRuleDto } from '../../../core/api/api-accounting.types';
import { ImportsApi } from '../../../core/api/api-workspace';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DigitsPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridState } from '../../../shared/data-grid/data-grid.types';
import { ListSource, listSource } from '../../../shared/data-grid/list-source';
import { saveBlob } from '../../../shared/data-grid/saved-filters';
import { displayNumber } from '../../../shared/document/lifecycle';
import { MkButton } from '../../../shared/ui/button';
import { LIFECYCLE_TONES, StatusChip } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { ACCOUNTING, ACCOUNTING_MODULE } from '../accounting.access';
import { CompanySelect, companyData } from '../common/company-scope';
import type { JournalRow } from './journals.page';

/** The gl.journals list, kept to the opening entries whatever the user filters, saves or exports. */
function openingOnly(source: ListSource<JournalRow>): ListSource<JournalRow> {
  const keep = <S extends Partial<GridState>>(state: S): S => ({ ...state, filters: { ...state.filters, kind: 'Opening' } });
  const start: GridState = { search: '', filters: {}, sortField: null, sortOrder: 1, groupBy: null, page: 1, pageSize: 25 };
  return {
    ...source,
    initialState: signal(null).asReadonly(),
    exporter: computed(() => {
      const run = source.exporter();
      return run ? (request) => run({ ...request, state: keep(request.state) }) : null;
    }),
    onState: (state) => source.onState(keep(state)),
    async load() {
      source.onState(keep(start));
      await source.load();
      // A default saved filter of the journals list replaced the state while loading.
      if (source.initialState()) source.onState(keep(start));
    },
  };
}

/**
 * Opening balances (P5): how to bring them in — the Excel import (one draft entry per company and date,
 * any difference on the opening-balances account) or an entry typed by hand — and the opening entries
 * made so far. Control accounts take their balances from their own imports (P6, P9).
 */
@Component({
  selector: 'mk-opening-balances-page',
  imports: [RouterLink, TranslatePipe, DigitsPipe, CanDirective, CompanySelect, DataGrid, GridCell, MkButton, StatusChip, Icon, Page],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'accounting.opening.title' | t" [subtitle]="'accounting.opening.hint' | t" width="wide">
      <mk-company-select mkActions />
      <div class="ways">
        <section class="way">
          <mk-icon name="file-excel" [size]="24" />
          <h2>{{ 'accounting.opening.importTitle' | t }}</h2>
          <p>{{ 'accounting.opening.importText' | t }}</p>
          <div class="actions" *mkCan="perm(R.journals, 'create'); module: M">
            <button type="button" mkButton="text" size="sm" (click)="template()"><mk-icon name="download" />{{ 'accounting.opening.template' | t }}</button>
            <a mkButton="tonal" size="sm" routerLink="/imports/gl.openingBalances"><mk-icon name="upload" />{{ 'accounting.common.import' | t }}</a>
          </div>
        </section>
        <section class="way">
          <mk-icon name="file-edit" [size]="24" />
          <h2>{{ 'accounting.opening.typeTitle' | t }}</h2>
          <p>{{ 'accounting.opening.typeText' | t }}</p>
          <div class="actions" *mkCan="perm(R.journals, 'create'); module: M">
            <a mkButton="tonal" size="sm" routerLink="/accounting/journals/new" [queryParams]="{ kind: 'Opening' }"><mk-icon name="plus" />{{ 'accounting.opening.new' | t }}</a>
          </div>
        </section>
        <section class="way">
          <mk-icon name="info-circle" [size]="24" />
          <h2>{{ 'accounting.opening.controlTitle' | t }}</h2>
          <p>{{ 'accounting.opening.controlText' | t }}</p>
          @if (canSetup() && setup.value(); as s) {
            @if (s.rule; as rule) {
              <p class="rule">{{ 'accounting.opening.differenceAccount' | t }} <bdi dir="ltr">{{ rule.accountCode | mkDigits }}</bdi> {{ ruleName(rule) }}</p>
            } @else {
              <p class="rule warn"><mk-icon name="exclamation-triangle" [size]="16" />{{ 'accounting.opening.noDifferenceAccount' | t }}</p>
              <a mkButton="text" size="sm" routerLink="/accounting/settings/posting-setup">{{ 'accounting.posting.title' | t }}</a>
            }
          }
        </section>
      </div>

      <h2 class="made">{{ 'accounting.opening.made' | t }}</h2>
      <mk-data-grid gridId="gl.openingEntries" [source]="list" [emptyTitle]="'accounting.opening.emptyTitle' | t" [emptyMessage]="'accounting.opening.emptyMessage' | t" (rowClick)="open($event.id)">
        <ng-template mkCell="status" let-row>
          <mk-status-chip [tone]="tones[$any(row).status] ?? 'outline'">{{ 'document.status.' + $any(row).status | t }}</mk-status-chip>
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `
    .ways { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr)); }
    .way { display: grid; gap: 8px; align-content: start; padding: 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); border: 1px solid var(--mk-outline-variant); }
    .way > mk-icon { color: var(--mk-primary); }
    h2 { margin: 0; font: var(--mk-title-m); }
    p { margin: 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-block-start: 4px; }
    .rule { color: var(--mk-on-surface); }
    .rule.warn { display: flex; align-items: center; gap: 6px; color: var(--mk-tertiary); }
    .made { margin-block: 24px 12px; }
  `,
})
export class OpeningBalancesPage {
  private readonly api = inject(AccountingApi);
  private readonly imports = inject(ImportsApi);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly session = inject(SessionService);

  protected readonly perm = perm;
  protected readonly R = ACCOUNTING;
  protected readonly M = ACCOUNTING_MODULE;
  protected readonly tones = LIFECYCLE_TONES;
  protected readonly canSetup = computed(() => this.session.can(perm(ACCOUNTING.postingSetup, 'view'), ACCOUNTING_MODULE));

  protected readonly setup = companyData(async (companyId) => {
    if (!this.canSetup()) return { rule: null as PostingRuleDto | null };
    const rules = await this.api.postingRules(companyId);
    return { rule: rules.find((r) => r.purpose === 'openingBalances' && !r.itemGroupId && !r.partnerGroupId) ?? null };
  });

  protected readonly list = openingOnly(
    listSource<JournalRow>('gl.journals', {
      columns: {
        number: { value: (r) => displayNumber(r), ltr: true, width: '150px', mobile: 'title' },
        status: { type: 'custom', width: '130px', mobile: 'status' },
        documentDate: { width: '120px', mobile: 'meta' },
        kind: { hidden: true, filter: false },
        autoReverse: { hidden: true },
        description: { mobile: 'subtitle' },
        totalDebit: { mobile: 'meta' },
      },
    }),
  );

  constructor() {
    void this.list.load();
  }

  protected ruleName(rule: PostingRuleDto): string {
    return this.i18n.locale() === 'ar' ? rule.accountNameAr : rule.accountNameEn;
  }

  protected open(id: string): void {
    void this.router.navigate(['/accounting/journals', id]);
  }

  protected async template(): Promise<void> {
    try {
      const file = await this.imports.template('gl.openingBalances', this.i18n.locale());
      saveBlob(file.blob, file.fileName ?? 'opening-balances.xlsx');
    } catch (error) {
      this.notify.error(error);
    }
  }
}
