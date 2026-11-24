import type { FormGroup } from '@angular/forms';
import type { ItemDto } from '../../core/api/api-inventory.types';
import type { ItemScan } from '../pickers/item-picker';
import type { SelectOption } from '../ui/options';

/**
 * How a line cell edits and shows:
 * - `text`, `number`, `quantity` (up to 6 decimals, or the column's), `money` (the document
 *   currency's decimals), `percent`, `rate` (8 decimals), `select` (`options`);
 * - pickers: `item` (search and scan), `unit` (the line item's units), `account`, `tax` (several
 *   codes), `costCenter`, `warehouse`;
 * - `computed` (read-only, from `value`), `custom` (`<ng-template mkLineCell="field">`).
 */
export type LineCellKind =
  | 'text'
  | 'number'
  | 'quantity'
  | 'money'
  | 'percent'
  | 'rate'
  | 'select'
  | 'item'
  | 'unit'
  | 'account'
  | 'tax'
  | 'costCenter'
  | 'warehouse'
  | 'computed'
  | 'custom';

/** One column of `<mk-line-editor>`: per document type (see line-presets.ts for item and account lines). */
export interface LineColumn<L extends FormGroup = FormGroup> {
  /** The line's control name, and the column id (computed and custom columns need no control). */
  field: string;
  headerKey: string;
  kind: LineCellKind;
  /** Desktop width (CSS length); a column without one takes the rest (descriptions). */
  width?: string;
  /** Fraction digits of number kinds; per line for a unit's decimals. Money defaults to the currency's. */
  decimals?: number | ((line: L, index: number) => number);
  min?: number | null;
  max?: number | null;
  suffix?: string;
  /** Shown as text, always or for some lines (a line copied from an order keeps its item). */
  readonly?: boolean | ((line: L, index: number) => boolean);
  /** A computed column's value: a number (shown per `format`) or a text. */
  value?: (line: L, index: number) => number | string | null;
  /** How a computed number shows. */
  format?: 'money' | 'quantity' | 'percent' | 'number';
  /** Summed in the sticky totals row. */
  total?: boolean;
  /** Journal and voucher lines: the two sides that must balance (the totals row shows the difference). */
  balance?: 'debit' | 'credit';
  /** A sensitive permission (cost, margin): the column is hidden without it, and when no line carries it. */
  sensitive?: string;
  options?: readonly SelectOption<unknown>[];
  /** `item`: blocked items for this use show disabled. */
  purpose?: 'sale' | 'purchase';
  /** `account`: control accounts are refused (manual journals). */
  noControl?: boolean;
  /** `unit`: the control holding the line's item (default `itemId`). */
  itemField?: string;
  /** On phones: `main` is the card's title line, `hidden` is left off the card. */
  mobile?: 'main' | 'hidden';
}

/** What the pickers of the lines work in: the document's company, branch, country, currency and date. */
export interface LineContext {
  companyId?: string | null;
  branchId?: string | null;
  country?: string | null;
  currency?: string | null;
  date?: string | null;
}

/** A line took an item (chosen or scanned): the page fills unit, price and tax. */
export interface LineItemEvent<L extends FormGroup = FormGroup> {
  line: L;
  index: number;
  item: ItemDto;
  /** Set when the item came from a scanned or typed code (its unit, a scale label's quantity). */
  scan: ItemScan | null;
}

/** A cell the user changed. */
export interface LineChange<L extends FormGroup = FormGroup> {
  line: L;
  index: number;
  field: string;
  value: unknown;
}
