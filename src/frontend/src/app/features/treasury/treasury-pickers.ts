import { ChangeDetectionStrategy, Component, forwardRef, inject, input } from '@angular/core';
import { NG_VALUE_ACCESSOR } from '@angular/forms';
import type { CustodianDto, ExpenseCategoryDto } from '../../core/api/api-treasury.types';
import { LookupPicker, PICKER_STYLES, PICKER_TEMPLATE, searchRecords } from '../../shared/pickers/lookup-picker';
import { MkOptionTemplate, MkSelectedTemplate } from '../../shared/ui/options';
import { MkSelect } from '../../shared/ui/select';
import { TreasuryLookups } from './treasury-lookups';

const IMPORTS = [MkSelect, MkOptionTemplate, MkSelectedTemplate];

/** An expense category (rent, electricity…) of the company, mapped to its expense account. */
@Component({
  selector: 'mk-expense-category-picker',
  imports: IMPORTS,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => ExpenseCategoryPicker), multi: true }],
  template: PICKER_TEMPLATE,
  styles: PICKER_STYLES,
})
export class ExpenseCategoryPicker extends LookupPicker<ExpenseCategoryDto> {
  private readonly treasury = inject(TreasuryLookups);
  readonly companyId = input<string | null>(null);
  protected readonly placeholderKey = 'treasury.pickers.category';

  protected async find(query: string) {
    return searchRecords((await this.treasury.categories(this.companyOf(this.companyId()))).filter((c) => c.isActive), query);
  }

  protected async byId(id: string) {
    return (await this.treasury.categories(this.companyOf(this.companyId()))).find((c) => c.id === id) ?? null;
  }
}

/** An employee who holds custody money. */
@Component({
  selector: 'mk-custodian-picker',
  imports: IMPORTS,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => CustodianPicker), multi: true }],
  template: PICKER_TEMPLATE,
  styles: PICKER_STYLES,
})
export class CustodianPicker extends LookupPicker<CustodianDto> {
  private readonly treasury = inject(TreasuryLookups);
  readonly companyId = input<string | null>(null);
  protected readonly placeholderKey = 'treasury.pickers.custodian';

  protected async find(query: string) {
    return searchRecords((await this.treasury.custodians(this.companyOf(this.companyId()))).filter((c) => c.isActive), query);
  }

  protected async byId(id: string) {
    return (await this.treasury.custodians(this.companyOf(this.companyId()))).find((c) => c.id === id) ?? null;
  }

  protected override detail(custodian: CustodianDto): string | null {
    return custodian.jobTitle ?? null;
  }
}
