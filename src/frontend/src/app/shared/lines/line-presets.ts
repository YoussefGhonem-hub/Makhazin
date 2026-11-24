import { FormControl, FormGroup, Validators } from '@angular/forms';
import type { LineColumn } from './line-editor.types';
import { itemLineAmounts } from './line-math';

/** An item line as the editor holds it (sales and purchase documents, transfers, counts…). */
export type ItemLineForm = FormGroup<{
  id: FormControl<string | null>;
  itemId: FormControl<string | null>;
  description: FormControl<string>;
  unitId: FormControl<string | null>;
  quantity: FormControl<number | null>;
  unitPrice: FormControl<number | null>;
  discountPercent: FormControl<number | null>;
  discountAmount: FormControl<number | null>;
  taxCodeIds: FormControl<string[]>;
  warehouseId: FormControl<string | null>;
  costCenterId: FormControl<string | null>;
}>;

export type ItemLineValues = ReturnType<ItemLineForm['getRawValue']>;

export function itemLineForm(values: Partial<ItemLineValues> = {}): ItemLineForm {
  return new FormGroup({
    id: new FormControl<string | null>(values.id ?? null),
    itemId: new FormControl<string | null>(values.itemId ?? null),
    description: new FormControl(values.description ?? '', { nonNullable: true, validators: [Validators.maxLength(500)] }),
    unitId: new FormControl<string | null>(values.unitId ?? null),
    quantity: new FormControl<number | null>(values.quantity ?? null, [Validators.min(0)]),
    unitPrice: new FormControl<number | null>(values.unitPrice ?? null, [Validators.min(0)]),
    discountPercent: new FormControl<number | null>(values.discountPercent ?? null, [Validators.min(0), Validators.max(100)]),
    discountAmount: new FormControl<number | null>(values.discountAmount ?? null, [Validators.min(0)]),
    taxCodeIds: new FormControl<string[]>(values.taxCodeIds ?? [], { nonNullable: true }),
    warehouseId: new FormControl<string | null>(values.warehouseId ?? null),
    costCenterId: new FormControl<string | null>(values.costCenterId ?? null),
  });
}

export interface ItemColumnOptions {
  /** Which way the items go: blocked items show disabled. */
  purpose?: 'sale' | 'purchase';
  /** A discount percent column (default on), and a discount amount column (default off). */
  discountPercent?: boolean;
  discountAmount?: boolean;
  /** The tax codes column (default on). */
  tax?: boolean;
  /** A warehouse column per line (default off: the document's warehouse). */
  warehouse?: boolean;
  costCenter?: boolean;
  /** The money decimals of the document's currency (the net column). */
  decimals?: number;
}

/** The usual item-line columns: item, description, unit, quantity, price, discount, tax, net. */
export function itemLineColumns(options: ItemColumnOptions = {}): LineColumn<ItemLineForm>[] {
  const decimals = options.decimals ?? 2;
  const columns: LineColumn<ItemLineForm>[] = [
    { field: 'itemId', headerKey: 'lines.item', kind: 'item', width: '200px', purpose: options.purpose, mobile: 'main' },
    { field: 'description', headerKey: 'lines.description', kind: 'text' },
    { field: 'unitId', headerKey: 'lines.unit', kind: 'unit', width: '112px' },
    { field: 'quantity', headerKey: 'lines.quantity', kind: 'quantity', width: '96px', min: 0, total: true },
    { field: 'unitPrice', headerKey: 'lines.unitPrice', kind: 'money', width: '112px', min: 0 },
  ];
  if (options.discountPercent ?? true) columns.push({ field: 'discountPercent', headerKey: 'lines.discountPercent', kind: 'percent', width: '80px', min: 0, max: 100, suffix: '%' });
  if (options.discountAmount) columns.push({ field: 'discountAmount', headerKey: 'lines.discountAmount', kind: 'money', width: '112px', min: 0 });
  if (options.tax ?? true) columns.push({ field: 'taxCodeIds', headerKey: 'lines.tax', kind: 'tax', width: '128px' });
  if (options.warehouse) columns.push({ field: 'warehouseId', headerKey: 'lines.warehouse', kind: 'warehouse', width: '160px' });
  if (options.costCenter) columns.push({ field: 'costCenterId', headerKey: 'lines.costCenter', kind: 'costCenter', width: '160px' });
  columns.push({
    field: 'net',
    headerKey: 'lines.net',
    kind: 'computed',
    format: 'money',
    width: '120px',
    total: true,
    value: (line) => itemLineAmounts(line.getRawValue(), decimals).net,
  });
  return columns;
}

/** A journal or voucher line: an account, a description, a debit or a credit, a cost center. */
export type AccountLineForm = FormGroup<{
  id: FormControl<string | null>;
  accountId: FormControl<string | null>;
  description: FormControl<string>;
  debit: FormControl<number | null>;
  credit: FormControl<number | null>;
  costCenterId: FormControl<string | null>;
}>;

export type AccountLineValues = ReturnType<AccountLineForm['getRawValue']>;

export function accountLineForm(values: Partial<AccountLineValues> = {}): AccountLineForm {
  return new FormGroup({
    id: new FormControl<string | null>(values.id ?? null),
    accountId: new FormControl<string | null>(values.accountId ?? null),
    description: new FormControl(values.description ?? '', { nonNullable: true, validators: [Validators.maxLength(500)] }),
    debit: new FormControl<number | null>(values.debit ?? null, [Validators.min(0)]),
    credit: new FormControl<number | null>(values.credit ?? null, [Validators.min(0)]),
    costCenterId: new FormControl<string | null>(values.costCenterId ?? null),
  });
}

export interface AccountColumnOptions {
  /** Control accounts refuse manual entries (journals): offer them disabled. Default on. */
  noControl?: boolean;
  costCenter?: boolean;
}

/** The usual account-line columns: account, description, debit, credit (balanced in the totals), cost center. */
export function accountLineColumns(options: AccountColumnOptions = {}): LineColumn<AccountLineForm>[] {
  const columns: LineColumn<AccountLineForm>[] = [
    { field: 'accountId', headerKey: 'lines.account', kind: 'account', width: '260px', noControl: options.noControl ?? true, mobile: 'main' },
    { field: 'description', headerKey: 'lines.description', kind: 'text' },
    { field: 'debit', headerKey: 'lines.debit', kind: 'money', width: '136px', min: 0, total: true, balance: 'debit' },
    { field: 'credit', headerKey: 'lines.credit', kind: 'money', width: '136px', min: 0, total: true, balance: 'credit' },
  ];
  if (options.costCenter ?? true) columns.push({ field: 'costCenterId', headerKey: 'lines.costCenter', kind: 'costCenter', width: '180px' });
  return columns;
}

/**
 * A debit and a credit on one line make no sense: typing one clears the other. Call once per line
 * form (the editor's `newLine` factory is a good place).
 */
export function oneSided(line: AccountLineForm): AccountLineForm {
  line.controls.debit.valueChanges.subscribe((v) => {
    if (v && line.controls.credit.value) line.controls.credit.setValue(null, { emitEvent: false });
  });
  line.controls.credit.valueChanges.subscribe((v) => {
    if (v && line.controls.debit.value) line.controls.debit.setValue(null, { emitEvent: false });
  });
  return line;
}
