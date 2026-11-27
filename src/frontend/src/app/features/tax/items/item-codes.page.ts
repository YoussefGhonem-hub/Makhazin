import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TaxApi } from '../../../core/api/api-tax';
import type { ItemDto } from '../../../core/api/api-tax.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { Badge } from '../../../shared/ui/chips';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { Page } from '../../../shared/ui/page';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { CompanyScope } from '../../accounting/common/company-scope';
import { exportRows } from '../../accounting/common/grid-file';
import { ItemCodeProblem, egsCode, itemCodeProblem } from '../tax-rules';

type ItemRow = ItemDto & { problem: ItemCodeProblem };

/**
 * Item codes for e-invoices (P8, ETA): every item needs its GS1 barcode or the EGS code registered on
 * the ETA portal (`EG-{registration}-{internal code}`). This screen checks them against the company's
 * registration and the GS1 check digit, and opens the item to fix one.
 */
@Component({
  selector: 'mk-item-codes-page',
  imports: [RouterLink, TranslatePipe, DataGrid, GridCell, Badge, EmptyState, Field, Icon, MkInput, MkRadioGroup, Page],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'tax.items.title' | t" [subtitle]="'tax.items.hint' | t" width="wide">
      @if (!canItems()) {
        <mk-empty-state [title]="'tax.items.noAccessTitle' | t" [message]="'tax.items.noAccessText' | t" />
      } @else {
        <div class="bar mk-panel">
          <mk-field for="ic-rin" [label]="'tax.items.registration' | t" [hint]="'tax.items.registrationHint' | t">
            <input mkInput id="ic-rin" [value]="registration()" (input)="registration.set($any($event.target).value.trim())" dir="ltr" inputmode="numeric" maxlength="9" />
          </mk-field>
          <mk-field for="ic-search" [label]="'grid.search' | t">
            <input mkInput id="ic-search" type="search" [value]="search()" (change)="find($any($event.target).value)" (keydown.enter)="find($any($event.target).value)" dir="auto" />
          </mk-field>
          <mk-radio-group appearance="segmented" [options]="filterOptions()" [value]="filter()" (valueChange)="filter.set($any($event))" [ariaLabel]="'grid.filters' | t" />
          @if (registration().length === 9) {
            <p class="egs">{{ 'tax.items.egsPattern' | t }} <bdi dir="ltr">{{ egs(registration()) }}</bdi></p>
          }
        </div>
        <mk-data-grid
          gridId="tax.itemCodes"
          [rows]="shown()"
          [columns]="columns()"
          [loading]="loading()"
          [error]="error()"
          [clickable]="false"
          [exporter]="exporter"
          [emptyTitle]="(filter() === 'problems' ? 'tax.items.allFine' : 'tax.items.emptyTitle') | t"
          (retry)="load()"
        >
          <ng-template mkCell="problem" let-row>
            @if ($any(row).problem; as p) {
              <mk-badge tone="danger">{{ 'tax.items.problem.' + p | t }}</mk-badge>
            } @else {
              <mk-badge tone="success">{{ 'tax.items.ok' | t }}</mk-badge>
            }
          </ng-template>
          <ng-template mkCell="fix" let-row>
            <a class="link" [routerLink]="['/inventory/items', $any(row).id]">{{ ($any(row).problem ? 'tax.items.fix' : 'tax.items.open') | t }}</a>
          </ng-template>
        </mk-data-grid>
        <p class="help"><mk-icon name="info-circle" [size]="16" />{{ 'tax.items.limit' | t: { count: limit } }}</p>
      }
    </mk-page>
  `,
  styles: `
    .bar { display: flex; flex-wrap: wrap; align-items: end; gap: 12px 20px; margin-block-end: 16px; padding: 12px 16px; }
    .bar mk-field { inline-size: 260px; max-inline-size: 100%; }
    .egs { margin: 0 0 8px; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .link { color: var(--mk-primary); }
    .help { display: flex; align-items: center; gap: 6px; margin: 12px 0 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
  `,
})
export class ItemCodesPage {
  private readonly api = inject(TaxApi);
  private readonly session = inject(SessionService);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);
  private readonly scope = inject(CompanyScope);

  protected readonly limit = 500;
  protected readonly canItems = computed(() => this.session.can('inv.items.view', 'inventory'));
  protected readonly registration = signal('');
  protected readonly search = signal('');
  protected readonly filter = signal<'problems' | 'all'>('problems');
  private readonly items = signal<ItemDto[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly rows = computed<ItemRow[]>(() => this.items().map((i) => ({ ...i, problem: itemCodeProblem(i, this.registration().length === 9 ? this.registration() : null) })));
  protected readonly shown = computed(() => (this.filter() === 'problems' ? this.rows().filter((r) => r.problem) : this.rows()));
  protected readonly filterOptions = computed(() => [
    { value: 'problems' as const, label: this.i18n.t('tax.items.onlyProblems', { count: this.rows().filter((r) => r.problem).length }) },
    { value: 'all' as const, label: this.i18n.t('tax.items.all') },
  ]);
  protected readonly columns = computed<GridColumn<ItemRow>[]>(() => [
    { field: 'code', headerKey: 'tax.items.item', ltr: true, width: '140px', mobile: 'meta' },
    { field: 'name', headerKey: 'tax.items.name', value: (r) => this.i18n.name(r), filter: 'text', mobile: 'title' },
    { field: 'taxCodeType', headerKey: 'tax.items.codeType', ltr: true, width: '110px', groupable: true },
    { field: 'taxItemCode', headerKey: 'tax.items.code', ltr: true, mobile: 'subtitle' },
    { field: 'problem', headerKey: 'common.status', type: 'custom', width: '200px', groupable: true, value: (r) => (r.problem ? this.i18n.t(`tax.items.problem.${r.problem}`) : this.i18n.t('tax.items.ok')), mobile: 'status' },
    { field: 'fix', headerKey: 'common.actions', type: 'custom', sortable: false, width: '120px' },
  ]);
  protected readonly exporter = exportRows<ItemRow>('item-codes', 'tax.items.title');

  constructor() {
    effect(() => {
      const company = this.scope.company();
      untracked(() => {
        if (!this.registration()) this.registration.set((company?.taxNumber ?? '').replace(/\D/g, '').slice(0, 9));
      });
    });
    if (this.canItems()) void this.load();
  }

  protected egs(registration: string): string {
    return egsCode(registration, this.i18n.t('tax.items.internalCode'));
  }

  protected find(text: string): void {
    if (text.trim() === this.search()) return;
    this.search.set(text.trim());
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.items.set(await this.api.items(this.search(), this.limit));
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }
}
