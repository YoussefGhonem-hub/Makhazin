/** One column of `<mk-data-grid>`. */
export interface GridColumn<T = unknown> {
  /** Row property, also the column id. */
  field: string;
  /** Translation key of the header; `label` wins when given (server-defined lists). */
  headerKey: string;
  label?: string;
  type?: 'text' | 'number' | 'money' | 'date' | 'datetime' | 'boolean' | 'custom';
  /** Display and sort value; defaults to `row[field]`. */
  value?: (row: T) => unknown;
  sortable?: boolean;
  /** Filter row control. `date` filters a range; `select` uses `options`. */
  filter?: 'text' | 'select' | 'number' | 'date' | 'boolean' | false;
  options?: { value: string; labelKey?: string; label?: string }[];
  groupable?: boolean;
  /** Codes, phones and numbers read left to right. */
  ltr?: boolean;
  align?: 'start' | 'end' | 'center';
  width?: string;
  frozen?: boolean;
  /** Hidden until picked in the column picker. */
  hidden?: boolean;
  /** Role on the phone card: the title line, the line under it, or small meta text. */
  mobile?: 'title' | 'subtitle' | 'meta' | 'status' | 'none';
  /**
   * A sensitive permission (`SENSITIVE.viewCost`…, core/session/permission-keys.ts): the column is
   * left out for users without it, and when no row carries the field (the backend omits it).
   */
  sensitive?: string;
  /** For `money` columns: the currency whose decimals the cells use (default 2). */
  currency?: string;
}

export type SortOrder = 1 | -1;

/** What a list is showing: what saved filters store and what a server-side list receives. */
export interface GridState {
  search: string;
  /** Per field: text, a select value, a number, `from|to` for dates, `true`/`false` for booleans. */
  filters: Record<string, string>;
  sortField: string | null;
  sortOrder: SortOrder;
  groupBy: string | null;
  page: number;
  pageSize: number;
}

/** A group header: its key, what it shows, how many rows and the sums of the numeric columns. */
export interface GridGroup {
  key: string;
  label: string;
  count: number;
  sums: Record<string, number>;
}

export interface SavedFilter {
  id: string;
  name: string;
  state: Partial<GridState>;
  isShared?: boolean;
  isDefault?: boolean;
  /** False for a colleague's shared filter: it can be used, not removed. */
  isMine?: boolean;
}

export interface SaveFilterOptions {
  isShared: boolean;
  isDefault: boolean;
}

/**
 * Saved filters (PHASES §3.2: every list supports saved filters). Server lists use the list engine's
 * store (shared and default filters); client lists keep them on the device.
 */
export interface SavedFilterStore {
  readonly supportsSharing?: boolean;
  list(gridId: string): Promise<SavedFilter[]>;
  save(gridId: string, name: string, state: Partial<GridState>, options?: SaveFilterOptions): Promise<SavedFilter>;
  remove(gridId: string, id: string): Promise<void>;
}

export type ExportFormat = 'xlsx' | 'pdf';

/** The export hook: the grid hands over what is on screen (filtered, sorted, visible columns). */
export interface ExportRequest<T = unknown> {
  format: ExportFormat;
  rows: T[];
  columns: GridColumn<T>[];
  state: GridState;
}
