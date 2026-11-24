import { ChangeDetectionStrategy, Component, booleanAttribute, forwardRef, input } from '@angular/core';
import { NG_VALUE_ACCESSOR } from '@angular/forms';
import type { AccountDto, AccountType, DimensionKind, DimensionValueDto } from '../../core/api/api-accounting.types';
import type { LocationInfo, LocationKind, WarehouseDto } from '../../core/api/api-inventory.types';
import type { PartnerLookupItem, PartnerRole } from '../../core/api/api-partners.types';
import type { RepDto } from '../../core/api/api-sales.types';
import type { TreasuryAccountDto, TreasuryAccountKind } from '../../core/api/api-treasury.types';
import type { UserLookup } from '../../core/api/api-types';
import { MkOptionTemplate, MkSelectedTemplate, SelectOption } from '../ui/options';
import { MkSelect } from '../ui/select';
import { LookupPicker, PICKER_STYLES, PICKER_TEMPLATE, searchRecords } from './lookup-picker';

const IMPORTS = [MkSelect, MkOptionTemplate, MkSelectedTemplate];

/**
 * A customer, a vendor or any partner (P6), searched on the server by code, name, tax number or
 * phone (`GET /api/partners/lookup`). `role` keeps customers or vendors only.
 *
 * ```html
 * <mk-partner-picker inputId="customer" formControlName="customerId" role="Customer" (picked)="onCustomer($event)" />
 * ```
 */
@Component({
  selector: 'mk-partner-picker',
  imports: IMPORTS,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => PartnerPicker), multi: true }],
  template: PICKER_TEMPLATE,
  styles: PICKER_STYLES,
})
export class PartnerPicker extends LookupPicker<PartnerLookupItem> {
  readonly role = input<PartnerRole | null>(null);

  protected get placeholderKey(): string {
    const role = this.role();
    return role === 'Customer' ? 'pickers.partner.customer' : role === 'Vendor' ? 'pickers.partner.vendor' : 'pickers.partner.any';
  }

  protected find(query: string) {
    return this.lookups.searchPartners(query, this.role());
  }

  protected byId(id: string) {
    return this.lookups.partner(id);
  }

  protected override detail(partner: PartnerLookupItem): string | null {
    return partner.taxNumber ?? null;
  }

  protected override disabledOption(partner: PartnerLookupItem): boolean {
    return !partner.isActive;
  }
}

/**
 * A general-ledger account (P5) from the company's chart of accounts (cached once). By default only
 * postable accounts (leaves, active) can be chosen; `all` lists the group accounts too (reports);
 * `noControl` refuses control accounts (receivables, payables, inventory — manual journals);
 * `types` keeps some account types.
 */
@Component({
  selector: 'mk-account-picker',
  imports: IMPORTS,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => AccountPicker), multi: true }],
  template: PICKER_TEMPLATE,
  styles: PICKER_STYLES,
})
export class AccountPicker extends LookupPicker<AccountDto> {
  readonly companyId = input<string | null>(null);
  /** Lists group accounts too (a report filter), not only postable ones. */
  readonly all = input(false, { transform: booleanAttribute });
  /** Control accounts (receivables, payables, inventory…) refuse manual entries: offer them disabled. */
  readonly noControl = input(false, { transform: booleanAttribute });
  readonly types = input<readonly AccountType[] | null>(null);

  protected readonly placeholderKey = 'pickers.account.placeholder';

  private list(): Promise<AccountDto[]> {
    return this.lookups.accounts(this.companyOf(this.companyId()));
  }

  protected async find(query: string) {
    const types = this.types();
    const list = (await this.list()).filter((a) => a.isActive && (this.all() || !a.isGroup) && (!types?.length || types.includes(a.type)));
    return searchRecords(list, query, 80);
  }

  protected async byId(id: string) {
    return (await this.list()).find((a) => a.id === id) ?? null;
  }

  protected override detail(account: AccountDto): string | null {
    return account.isControl ? this.i18n.t('pickers.account.control') : this.i18n.t(`pickers.accountType.${account.type}`);
  }

  protected override disabledOption(account: AccountDto): boolean {
    return this.noControl() && account.isControl;
  }
}

/** A warehouse (P9) of the company, optionally of one branch. */
@Component({
  selector: 'mk-warehouse-picker',
  imports: IMPORTS,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => WarehousePicker), multi: true }],
  template: PICKER_TEMPLATE,
  styles: PICKER_STYLES,
})
export class WarehousePicker extends LookupPicker<WarehouseDto> {
  readonly companyId = input<string | null>(null);
  /** Only the warehouses of this branch (a document's branch). */
  readonly branchId = input<string | null>(null);

  protected readonly placeholderKey = 'pickers.warehouse.placeholder';

  private list(): Promise<WarehouseDto[]> {
    return this.lookups.warehouses(this.companyOf(this.companyId()));
  }

  protected async find(query: string) {
    const branch = this.branchId();
    return searchRecords((await this.list()).filter((w) => w.isActive && (!branch || w.branchId === branch)), query);
  }

  protected async byId(id: string) {
    return (await this.list()).find((w) => w.id === id) ?? null;
  }
}

/** A location (aisle / rack / bin, or a virtual one) of one warehouse. */
@Component({
  selector: 'mk-location-picker',
  imports: IMPORTS,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => LocationPicker), multi: true }],
  template: PICKER_TEMPLATE,
  styles: PICKER_STYLES,
})
export class LocationPicker extends LookupPicker<LocationInfo> {
  readonly warehouseId = input<string | null>(null);
  readonly companyId = input<string | null>(null);
  /** Only these kinds (for example `['Default', 'Bin']` for a put-away). */
  readonly kinds = input<readonly LocationKind[] | null>(null);

  protected readonly placeholderKey = 'pickers.location.placeholder';

  private async list(): Promise<LocationInfo[]> {
    const warehouses = await this.lookups.warehouses(this.companyOf(this.companyId()));
    const id = this.warehouseId();
    return warehouses.filter((w) => !id || w.id === id).flatMap((w) => w.locations);
  }

  protected async find(query: string) {
    const kinds = this.kinds();
    return searchRecords((await this.list()).filter((l) => l.isActive && (!kinds?.length || kinds.includes(l.kind))), query);
  }

  protected async byId(id: string) {
    return (await this.list()).find((l) => l.id === id) ?? null;
  }

  protected override detail(location: LocationInfo): string | null {
    return location.kind === 'Default' || location.kind === 'Bin' ? null : this.i18n.t(`pickers.locationKind.${location.kind}`);
  }
}

/**
 * A cash box or bank account (P7). `kind` keeps one kind; `purpose` keeps the accounts the user
 * may receive into or pay from; `currency` keeps one currency.
 */
@Component({
  selector: 'mk-treasury-account-picker',
  imports: IMPORTS,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => TreasuryAccountPicker), multi: true }],
  template: PICKER_TEMPLATE,
  styles: PICKER_STYLES,
})
export class TreasuryAccountPicker extends LookupPicker<TreasuryAccountDto> {
  readonly companyId = input<string | null>(null);
  readonly branchId = input<string | null>(null);
  readonly kind = input<TreasuryAccountKind | null>(null);
  readonly purpose = input<'receive' | 'pay' | null>(null);
  readonly currency = input<string | null>(null);

  protected get placeholderKey(): string {
    const kind = this.kind();
    return kind === 'CashBox' ? 'pickers.treasury.cashBox' : kind === 'BankAccount' ? 'pickers.treasury.bank' : 'pickers.treasury.any';
  }

  private list(): Promise<TreasuryAccountDto[]> {
    return this.lookups.treasuryAccounts(this.companyOf(this.companyId()));
  }

  protected async find(query: string) {
    const kind = this.kind();
    const purpose = this.purpose();
    const currency = this.currency();
    const branch = this.branchId();
    const list = (await this.list()).filter(
      (a) =>
        a.isActive &&
        (!kind || a.kind === kind) &&
        (!currency || a.currencyCode === currency) &&
        (!branch || a.branchId === branch) &&
        (purpose !== 'receive' || a.canReceive) &&
        (purpose !== 'pay' || a.canPay),
    );
    return searchRecords(list, query);
  }

  protected async byId(id: string) {
    return (await this.list()).find((a) => a.id === id) ?? null;
  }

  protected override detail(account: TreasuryAccountDto): string | null {
    return [account.currencyCode, account.bankName].filter(Boolean).join(' · ') || null;
  }
}

/** A value of a dimension (P5): a cost center, a project or a sales rep dimension. */
@Component({
  selector: 'mk-dimension-picker',
  imports: IMPORTS,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => DimensionPicker), multi: true }],
  template: PICKER_TEMPLATE,
  styles: PICKER_STYLES,
})
export class DimensionPicker extends LookupPicker<DimensionValueDto> {
  readonly kind = input<DimensionKind>('CostCenter');
  readonly companyId = input<string | null>(null);

  protected get placeholderKey(): string {
    return `pickers.dimension.${this.kind()}`;
  }

  private list(): Promise<DimensionValueDto[]> {
    return this.lookups.dimensionValues(this.kind(), this.companyOf(this.companyId()));
  }

  protected async find(query: string) {
    return searchRecords((await this.list()).filter((v) => v.isActive), query);
  }

  protected async byId(id: string) {
    return (await this.list()).find((v) => v.id === id) ?? null;
  }
}

/** A sales rep (P12). */
@Component({
  selector: 'mk-sales-rep-picker',
  imports: IMPORTS,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => SalesRepPicker), multi: true }],
  template: PICKER_TEMPLATE,
  styles: PICKER_STYLES,
})
export class SalesRepPicker extends LookupPicker<RepDto> {
  /** Only the reps of this branch (and those of no branch). */
  readonly branchId = input<string | null>(null);

  protected readonly placeholderKey = 'pickers.rep.placeholder';

  protected async find(query: string) {
    const branch = this.branchId();
    return searchRecords((await this.lookups.reps()).filter((r) => r.isActive && (!branch || !r.branchId || r.branchId === branch)), query);
  }

  protected async byId(id: string) {
    return (await this.lookups.reps()).find((r) => r.id === id) ?? null;
  }

  protected override detail(rep: RepDto): string | null {
    return rep.phone ?? rep.email ?? null;
  }
}

/** A member of the tenant, searched by name or email (`GET /api/users/lookup`). */
@Component({
  selector: 'mk-user-picker',
  imports: IMPORTS,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => UserPicker), multi: true }],
  template: PICKER_TEMPLATE,
  styles: PICKER_STYLES,
})
export class UserPicker extends LookupPicker<UserLookup> {
  protected readonly placeholderKey = 'pickers.user.placeholder';

  protected find(query: string) {
    return this.lookups.searchUsers(query);
  }

  protected byId(id: string) {
    return this.lookups.user(id);
  }

  override codeOf(user: UserLookup): string {
    void user;
    return '';
  }

  override nameOf(user: UserLookup): string {
    return user.displayName;
  }

  protected override option(user: UserLookup): SelectOption<string> {
    return { value: user.id, label: user.displayName };
  }

  protected override detail(user: UserLookup): string | null {
    return user.email;
  }
}
