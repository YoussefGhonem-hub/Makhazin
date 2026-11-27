import { ChangeDetectionStrategy, Component, Injector, OnInit, computed, inject, runInInjectionContext, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid } from '../../../shared/data-grid/data-grid';
import type { GridColumn, GridState } from '../../../shared/data-grid/data-grid.types';
import { listSource, type ListSource } from '../../../shared/data-grid/list-source';
import { PartnerPicker } from '../../../shared/pickers/pickers';
import { Field } from '../../../shared/ui/form/field';
import { Page } from '../../../shared/ui/page';
import { SkeletonList } from '../../../shared/ui/skeleton';
import { SALES_LINKS } from '../sales.access';

interface CustomerRow {
  id: string;
  code: string;
  nameAr: string;
}

const CUSTOMERS: Partial<GridState> = { filters: { isCustomer: 'true' } };

/**
 * The customers' sales profiles (ADR 0014 §1): pick a customer — from the partners' list (customers only; a rep sees their own) or by
 * search — to open their rep, price list, credit limits and the credit position now. The customer's master record stays the partners'.
 */
@Component({
  selector: 'mk-sales-customers-page',
  imports: [ReactiveFormsModule, TranslatePipe, Page, DataGrid, PartnerPicker, Field, SkeletonList],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'sales.customers.title' | t" [subtitle]="'sales.customers.subtitle' | t" width="wide">
      <div class="toolbar">
        <mk-field for="customer-pick" [label]="'sales.customers.open' | t">
          <mk-partner-picker inputId="customer-pick" [formControl]="pick" role="Customer" (picked)="$event && open($event)" />
        </mk-field>
      </div>
      @if (canList()) {
        @if (list(); as source) {
          <mk-data-grid
            gridId="sa.customers"
            [source]="source"
            [initialState]="startState"
            [emptyTitle]="'sales.customers.emptyTitle' | t"
            [emptyMessage]="'sales.customers.empty' | t"
            (rowClick)="open($event)"
          />
        } @else {
          <mk-skeleton-list [count]="6" />
        }
      }
    </mk-page>
  `,
  styles: `
    .toolbar { display: flex; gap: 12px; margin-block-end: 12px; }
    .toolbar > * { flex: 0 1 360px; }
  `,
})
export class CustomersPage implements OnInit {
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly session = inject(SessionService);

  protected readonly pick = new FormControl<string | null>(null);
  protected readonly startState = CUSTOMERS;
  protected readonly canList = computed(() => this.session.can(SALES_LINKS.partnersView));
  protected readonly list = signal<ListSource<CustomerRow> | null>(null);

  ngOnInit(): void {
    if (!this.canList()) return;
    const columns: Record<string, Partial<GridColumn<CustomerRow>>> = {
      code: { ltr: true, width: '130px', mobile: 'title' },
      nameAr: { mobile: 'subtitle' },
      isVendor: { hidden: true },
    };
    const source = runInInjectionContext(this.injector, () => listSource<CustomerRow>('bp.partners', { columns }));
    source.onState({ search: '', filters: { isCustomer: 'true' }, sortField: 'code', sortOrder: 1, groupBy: null, page: 1, pageSize: 25 });
    this.list.set(source);
    void source.load();
  }

  protected open(row: { id: string }): void {
    void this.router.navigate(['/sales/customers', row.id]);
  }
}
