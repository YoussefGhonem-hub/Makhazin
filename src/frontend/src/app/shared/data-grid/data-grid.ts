import { CdkDrag, CdkDragDrop, CdkDragHandle, CdkDropList, moveItemInArray } from '@angular/cdk/drag-drop';
import { CdkVirtualScrollViewport, ScrollingModule } from '@angular/cdk/scrolling';
import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Directive,
  ElementRef,
  TemplateRef,
  booleanAttribute,
  computed,
  contentChildren,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { readLocal, writeLocal } from '../../core/storage';
import { I18n } from '../../core/i18n/i18n.service';
import { formatAmount, formatNumber } from '../../core/i18n/format';
import { AmountPipe, DatePipe, DigitsPipe, NumberPipe, TranslatePipe } from '../../core/i18n/pipes';
import { PreferencesService } from '../../core/theme/preferences.service';
import { SensitiveFields } from '../security/sensitive';
import { LayoutService } from '../../core/theme/layout.service';
import { ThemeService } from '../../core/theme/theme.service';
import { MkButton, MkIconButton } from '../ui/button';
import { MkCheckbox } from '../ui/checkbox';
import { MkDateRangePicker } from '../ui/date-picker';
import type { DateRange } from '../ui/calendar';
import { EmptyState } from '../ui/empty-state';
import { Icon } from '../ui/icon/icon';
import { MkInput } from '../ui/input';
import { MenuItem, MkContextMenuTrigger, MkMenuButton, MkMenuList } from '../ui/menu';
import { MkNumberInput } from '../ui/number-input';
import type { SelectOption } from '../ui/options';
import { PageChange, MkPaginator } from '../ui/paginator';
import { MkPopover } from '../ui/popover';
import { Pressable } from '../ui/pressable';
import { MkSelect } from '../ui/select';
import { SkeletonList } from '../ui/skeleton';
import { MkProgressBar } from '../ui/spinner';
import { StateSwitcher, StateTemplate, ViewState } from '../ui/state-switcher';
import type { ExportFormat, ExportRequest, GridColumn, GridGroup, GridState, SavedFilter, SavedFilterStore, SortOrder } from './data-grid.types';
import type { ListSource } from './list-source';
import { LocalSavedFilters } from './saved-filters';

/** A custom cell: `<ng-template mkCell="status" let-row>…</ng-template>`. */
@Directive({ selector: 'ng-template[mkCell]' })
export class GridCell {
  readonly mkCell = input.required<string>();
  readonly template = inject(TemplateRef<{ $implicit: unknown }>);
}

/** A table body entry: a group header or a row. */
type Entry<T> = { kind: 'group'; group: GridGroup } | { kind: 'row'; row: T; index: number };

/** What the grid remembers per list on this device: column order, widths and hidden columns. */
interface ColumnPrefs {
  order: string[];
  widths: Record<string, number>;
  hidden: string[];
}

const PAGE_SIZES = [10, 25, 50, 100];
const MIN_WIDTH = 64;

/**
 * The list and report grid (DESIGN §10.1), our own table (WAI-ARIA APG grid):
 * - a panel toolbar with search, the filter row toggle, saved filters, group-by, export and the
 *   column picker (show, hide and reorder by dragging or Alt + arrows), plus the page's own actions
 *   (`[mkGridActions]`);
 * - a sticky header in the panel colour and an optional sticky first column; 40px rows on desktop,
 *   52px on touch; columns resize by dragging the header edge (or with the arrow keys on it);
 * - keyboard: one tab stop, arrows move between cells (mirrored in Arabic), Home / End, Ctrl+Home /
 *   Ctrl+End, Page Up / Page Down; Enter opens the row (or sorts on a header); Space selects;
 * - row selection (`selectable`, `[(selection)]`), row actions (a menu per row and on right-click);
 * - collapsible group headers with their count and the sums of numeric columns;
 * - skeleton rows while loading, the empty state with its action, an error with Retry, a progress
 *   bar while reloading;
 * - pages, or `virtual` scrolling for long client lists;
 * - on phones each row becomes a card with the key fields.
 *
 * Client-side by default (search, filters, sort, paging on the given rows). With `serverSide`
 * the grid reports its state (`stateChange`) and shows `totalRecords` and the server's `groups`
 * (see shared/data-grid/list-source.ts for the list engine).
 */
@Component({
  selector: 'mk-data-grid',
  imports: [
    NgTemplateOutlet,
    ScrollingModule,
    CdkDropList,
    CdkDrag,
    CdkDragHandle,
    TranslatePipe,
    NumberPipe,
    AmountPipe,
    DatePipe,
    DigitsPipe,
    Icon,
    Pressable,
    SkeletonList,
    EmptyState,
    StateSwitcher,
    StateTemplate,
    MkButton,
    MkIconButton,
    MkCheckbox,
    MkInput,
    MkSelect,
    MkNumberInput,
    MkDateRangePicker,
    MkPopover,
    MkMenuButton,
    MkMenuList,
    MkContextMenuTrigger,
    MkPaginator,
    MkProgressBar,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './data-grid.html',
  styleUrl: './data-grid.scss',
})
export class DataGrid<T extends object = Record<string, unknown>> {
  private readonly i18n = inject(I18n);
  protected readonly layout = inject(LayoutService);
  private readonly theme = inject(ThemeService);
  private readonly localFilters = inject(LocalSavedFilters);
  private readonly sensitive = inject(SensitiveFields);
  private readonly prefs = inject(PreferencesService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  /** Identifies the list for saved filters and remembered columns. */
  readonly gridId = input.required<string>();
  /** A server list (shared/data-grid/list-source.ts); it supplies rows, columns, groups, saved filters and export. */
  readonly source = input<ListSource<T> | null>(null);
  readonly rows = input<T[]>([]);
  readonly columns = input<GridColumn<T>[]>([]);
  readonly loading = input(false);
  readonly error = input<string | null>(null);
  readonly dataKey = input('id');
  readonly searchable = input(true);
  readonly pageSize = input(25);
  readonly serverSide = input(false);
  readonly totalRecords = input<number | null>(null);
  /** Server-side group summaries (count and sums for the whole result, not only this page). */
  readonly groups = input<GridGroup[] | null>(null);
  /** A state to apply (a default saved filter, a link); applied whenever it changes. */
  readonly initialState = input<Partial<GridState> | null>(null);
  readonly clickable = input(true);
  readonly emptyTitle = input<string>('');
  readonly emptyMessage = input<string | null>(null);
  readonly emptyActionLabel = input<string | null>(null);
  /** Saved filters store; defaults to the device store. `null` hides the button. */
  readonly savedFilters = input<SavedFilterStore | null | undefined>(undefined);
  /** The export hook; without it the export menu is hidden. */
  readonly exporter = input<((request: ExportRequest<T>) => void) | null>(null);
  /** A checkbox column; the chosen rows are in `selection`. */
  readonly selectable = input(false, { transform: booleanAttribute });
  readonly selection = model<T[]>([]);
  /** The actions of a row (a menu at the row's end and on right-click). */
  readonly rowActions = input<((row: T) => MenuItem[]) | null>(null);
  /** Keeps the first column in view while scrolling sideways. */
  readonly stickyFirstColumn = input(false, { transform: booleanAttribute });
  /** Client lists only: all rows in one virtually scrolled body instead of pages. */
  readonly virtual = input(false, { transform: booleanAttribute });
  /** The body height in virtual mode. */
  readonly height = input(560);
  /** A totals row under the table: the sums of the number and money columns over every filtered row (client lists). */
  readonly totals = input(false, { transform: booleanAttribute });

  protected readonly allRows = computed(() => this.source()?.rows() ?? this.rows());
  /** The columns, without the sensitive ones the user may not see (or that no row carries). */
  protected readonly allColumns = computed(() => this.sensitive.columns(this.source()?.columns() ?? this.columns(), this.allRows()), {
    equal: (a, b) => a.length === b.length && a.every((column, i) => column === b[i]),
  });
  protected readonly busy = computed(() => this.source()?.loading() ?? this.loading());
  protected readonly failure = computed(() => this.source()?.error() ?? this.error());
  protected readonly server = computed(() => !!this.source() || this.serverSide());
  protected readonly groupList = computed(() => this.source()?.groups() ?? this.groups());
  protected readonly startState = computed(() => this.source()?.initialState() ?? this.initialState());
  protected readonly exportFn = computed(() => (this.source() ? this.source()!.exporter() : this.exporter()));
  private readonly totalCount = computed(() => this.source()?.total() ?? this.totalRecords());
  protected readonly isVirtual = computed(() => this.virtual() && !this.server());

  readonly rowClick = output<T>();
  readonly retry = output<void>();
  readonly emptyAction = output<void>();
  readonly stateChange = output<GridState>();

  private readonly cellTemplates = contentChildren(GridCell);
  /** Custom cells handed over by a wrapper (the report page), besides the grid's own content. */
  readonly cellDefs = input<readonly GridCell[]>([]);
  protected readonly cells = computed(() => new Map([...this.cellDefs(), ...this.cellTemplates()].map((c) => [c.mkCell(), c.template])));
  private readonly viewport = viewChild(CdkVirtualScrollViewport);

  protected readonly search = signal('');
  protected readonly filters = signal<Record<string, string>>({});
  protected readonly showFilters = signal(false);
  protected readonly sortField = signal<string | null>(null);
  protected readonly sortOrder = signal<SortOrder>(1);
  protected readonly groupBy = signal<string | null>(null);
  protected readonly first = signal(0);
  protected readonly rowsPerPage = signal(25);
  protected readonly hiddenColumns = signal<Set<string>>(new Set());
  protected readonly columnOrder = signal<string[]>([]);
  protected readonly widths = signal<Record<string, number>>({});
  protected readonly collapsed = signal<Set<string>>(new Set());
  protected readonly saved = signal<SavedFilter[]>([]);
  protected readonly savingFilter = signal(false);
  protected readonly newFilterName = signal('');
  protected readonly newFilterShared = signal(false);
  protected readonly newFilterDefault = signal(false);
  /** The cell that takes Tab: [row, column] in the rendered grid (row 0 is the header). */
  protected readonly focusCell = signal<[number, number]>([0, 0]);
  /** Virtual mode: how far the rendered rows are moved down, so the sticky header stays on top. */
  protected readonly stickyOffset = signal(0);

  protected readonly pageSizes = PAGE_SIZES;

  constructor() {
    effect(() => {
      const size = this.pageSize();
      untracked(() => this.rowsPerPage.set(size));
    });
    // Column order, widths and hidden columns: the list's defaults, then what this device remembers.
    effect(() => {
      const columns = this.allColumns();
      const id = this.gridId();
      untracked(() => {
        const prefs = this.readPrefs(id);
        const fields = columns.map((c) => c.field);
        const order = [...(prefs?.order ?? []).filter((f) => fields.includes(f)), ...fields.filter((f) => !prefs?.order.includes(f))];
        this.columnOrder.set(order);
        this.widths.set(prefs?.widths ?? {});
        this.hiddenColumns.set(new Set(prefs ? prefs.hidden.filter((f) => fields.includes(f)) : columns.filter((c) => c.hidden).map((c) => c.field)));
      });
    });
    effect(() => {
      const store = this.store();
      const id = this.gridId();
      if (store) void store.list(id).then((list) => this.saved.set(list));
    });
    effect(() => {
      const state = this.startState();
      if (state) untracked(() => this.apply(state, false));
    });
    // Virtual mode: the header is sticky inside a moved block; move it back by the same amount.
    effect((onCleanup) => {
      const viewport = this.viewport();
      if (!viewport) return;
      const subscription = viewport.renderedRangeStream.subscribe(() => this.stickyOffset.set(viewport.getOffsetToRenderedContentStart() ?? 0));
      onCleanup(() => subscription.unsubscribe());
    });
    inject(DestroyRef).onDestroy(() => {
      this.stopResize?.();
      clearTimeout(this.typingTimer);
    });
  }

  protected readonly store = computed<SavedFilterStore | null>(() => {
    const given = this.savedFilters();
    if (given === undefined && this.source()) return this.source()!.savedFilters;
    return given === undefined ? this.localFilters : given;
  });

  /** All columns in the user's order. */
  protected readonly orderedColumns = computed(() => {
    const byField = new Map(this.allColumns().map((c) => [c.field, c]));
    const order = this.columnOrder();
    const ordered = order.map((f) => byField.get(f)).filter((c): c is GridColumn<T> => !!c);
    return [...ordered, ...this.allColumns().filter((c) => !order.includes(c.field))];
  });
  protected readonly visibleColumns = computed(() => this.orderedColumns().filter((c) => !this.hiddenColumns().has(c.field)));
  protected readonly groupable = computed(() => this.allColumns().filter((c) => c.groupable));
  protected readonly filterable = computed(() => this.allColumns().some((c) => c.filter));
  protected readonly hasActions = computed(() => !!this.rowActions());
  /** Every rendered column: the checkbox, the data columns, the actions. */
  protected readonly columnCount = computed(() => this.visibleColumns().length + (this.selectable() ? 1 : 0) + (this.hasActions() ? 1 : 0));
  protected readonly groupOptions = computed<SelectOption<string | null>[]>(() => [
    { value: null, label: this.i18n.t('grid.noGrouping') },
    ...this.groupable().map((c) => ({ value: c.field, label: this.label(c) })),
  ]);
  protected readonly booleanOptions = computed<SelectOption<string>[]>(() => [
    { value: '', label: this.i18n.t('grid.all') },
    { value: 'true', label: this.i18n.t('common.yes') },
    { value: 'false', label: this.i18n.t('common.no') },
  ]);

  protected readonly state = computed<GridState>(() => ({
    search: this.search(),
    filters: this.filters(),
    sortField: this.sortField(),
    sortOrder: this.sortOrder(),
    groupBy: this.groupBy(),
    page: Math.floor(this.first() / this.rowsPerPage()) + 1,
    pageSize: this.rowsPerPage(),
  }));

  /** Search, column filters, grouping and sort, on the client. */
  protected readonly view = computed<T[]>(() => {
    const rows = this.allRows();
    if (this.server()) {
      return rows;
    }
    const columns = this.allColumns();
    const term = this.search().trim().toLocaleLowerCase();
    const filters = Object.entries(this.filters()).filter(([, v]) => v);
    let result = rows.filter((row) => {
      if (term && !columns.some((c) => this.text(row, c).toLocaleLowerCase().includes(term))) {
        return false;
      }
      return filters.every(([field, value]) => {
        const column = columns.find((c) => c.field === field);
        return column ? this.matches(row, column, value) : true;
      });
    });
    const group = this.groupBy();
    const sortField = this.sortField();
    const sortColumn = columns.find((c) => c.field === sortField);
    const groupColumn = columns.find((c) => c.field === group);
    if (sortColumn || groupColumn) {
      const order = this.sortOrder();
      result = [...result].sort((a, b) => {
        if (groupColumn) {
          const g = compare(this.raw(a, groupColumn), this.raw(b, groupColumn), this.i18n.locale());
          if (g !== 0) return g;
        }
        return sortColumn ? order * compare(this.raw(a, sortColumn), this.raw(b, sortColumn), this.i18n.locale()) : 0;
      });
    }
    return result;
  });

  protected readonly total = computed(() => (this.server() ? (this.totalCount() ?? this.allRows().length) : this.view().length));

  protected readonly viewState = computed<ViewState>(() => {
    if (this.failure()) return 'error';
    if (this.busy() && this.allRows().length === 0 && !this.hasCriteria()) return 'loading';
    return this.allRows().length === 0 && !this.hasCriteria() ? 'empty' : 'content';
  });

  private readonly hasCriteria = computed(() => !!this.search().trim() || Object.values(this.filters()).some(Boolean));
  protected readonly noMatches = computed(() => this.view().length === 0 && (this.allRows().length > 0 || this.hasCriteria()));

  /** The rows of the current page (all of them in virtual mode). */
  protected readonly page = computed(() => {
    if (this.server() || this.isVirtual()) return this.view();
    return this.view().slice(this.first(), this.first() + this.rowsPerPage());
  });

  /** Group summaries: the server's, or counted and summed here. */
  protected readonly groupSummaries = computed<Map<string, GridGroup>>(() => {
    const column = this.allColumns().find((c) => c.field === this.groupBy());
    const map = new Map<string, GridGroup>();
    if (!column) return map;
    const given = this.groupList();
    if (this.server() && given) {
      for (const g of given) map.set(g.key, g);
      return map;
    }
    const numeric = this.allColumns().filter((c) => c.type === 'number' || c.type === 'money');
    for (const row of this.view()) {
      const key = this.groupKey(row, column);
      const group = map.get(key) ?? { key, label: this.text(row, column), count: 0, sums: {} };
      group.count++;
      for (const n of numeric) {
        const v = Number(this.raw(row, n));
        if (!Number.isNaN(v)) group.sums[n.field] = (group.sums[n.field] ?? 0) + v;
      }
      map.set(key, group);
    }
    return map;
  });

  /** The table body: group headers followed by their rows (hidden while collapsed). */
  protected readonly entries = computed<Entry<T>[]>(() => {
    const rows = this.page();
    const column = this.allColumns().find((c) => c.field === this.groupBy());
    if (!column) return rows.map((row, index) => ({ kind: 'row', row, index }));
    const summaries = this.groupSummaries();
    const collapsed = this.collapsed();
    const entries: Entry<T>[] = [];
    let current: string | null = null;
    rows.forEach((row, index) => {
      const key = this.groupKey(row, column);
      if (key !== current) {
        current = key;
        const summary = summaries.get(key) ?? { key, label: '', count: 0, sums: {} };
        entries.push({ kind: 'group', group: { ...summary, label: this.text(row, column) || this.i18n.t('grid.none') } });
      }
      if (!collapsed.has(key)) entries.push({ kind: 'row', row, index });
    });
    return entries;
  });

  protected readonly sumColumns = computed(() => this.visibleColumns().filter((c) => c.type === 'number' || c.type === 'money'));

  /** The totals row: sums over every filtered row of the client list (null without `totals`, on server lists, or with no rows). */
  protected readonly grandTotals = computed<Record<string, number> | null>(() => {
    if (!this.totals() || this.server()) return null;
    const rows = this.view();
    const columns = this.sumColumns();
    if (!rows.length || !columns.length) return null;
    const sums: Record<string, number> = {};
    for (const column of columns) {
      let sum = 0;
      for (const row of rows) {
        const v = Number(this.raw(row, column));
        if (!Number.isNaN(v)) sum += v;
      }
      sums[column.field] = sum;
    }
    return sums;
  });

  /** A group or grand total: money in its currency's decimals, other numbers up to 2 decimals. */
  protected sumText(column: GridColumn<T>, value: number | undefined): string {
    if (value === undefined) return '';
    const locale = this.prefs.locale();
    const digits = this.prefs.digitStyle();
    return column.type === 'money' ? formatAmount(value, column.currency, locale, digits) : formatNumber(value, locale, digits, { maximumFractionDigits: 2 });
  }

  protected readonly exportItems = computed<MenuItem[]>(() => [
    { label: this.i18n.t('grid.exportExcel'), icon: 'file-excel', command: () => this.exportAs('xlsx') },
    { label: this.i18n.t('grid.exportPdf'), icon: 'file-pdf', command: () => this.exportAs('pdf') },
  ]);

  // ---- Selection -------------------------------------------------------------------------------

  private key(row: T): unknown {
    return (row as Record<string, unknown>)[this.dataKey()];
  }

  private readonly selectedKeys = computed(() => new Set(this.selection().map((r) => this.key(r))));

  protected isSelected(row: T): boolean {
    return this.selectedKeys().has(this.key(row));
  }

  protected readonly pageRows = computed(() => this.entries().filter((e): e is Extract<Entry<T>, { kind: 'row' }> => e.kind === 'row').map((e) => e.row));
  protected readonly allSelected = computed(() => this.pageRows().length > 0 && this.pageRows().every((r) => this.isSelected(r)));
  protected readonly someSelected = computed(() => !this.allSelected() && this.pageRows().some((r) => this.isSelected(r)));

  protected toggleRow(row: T, selected = !this.isSelected(row)): void {
    const key = this.key(row);
    const others = this.selection().filter((r) => this.key(r) !== key);
    this.selection.set(selected ? [...others, row] : others);
  }

  protected toggleAll(selected: boolean): void {
    const keys = new Set(this.pageRows().map((r) => this.key(r)));
    const others = this.selection().filter((r) => !keys.has(this.key(r)));
    this.selection.set(selected ? [...others, ...this.pageRows()] : others);
  }

  // ---- Cells -----------------------------------------------------------------------------------

  protected label(column: GridColumn<T>): string {
    return column.label ?? this.i18n.t(column.headerKey);
  }

  protected optionLabel(option: { labelKey?: string; label?: string; value: string }): string {
    return option.label ?? (option.labelKey ? this.i18n.t(option.labelKey) : option.value);
  }

  protected raw(row: T, column: GridColumn<T>): unknown {
    return column.value ? column.value(row) : (row as Record<string, unknown>)[column.field];
  }

  protected text(row: T, column: GridColumn<T>): string {
    const value = this.raw(row, column);
    if (value === null || value === undefined) return '';
    if (column.options) {
      const option = column.options.find((o) => o.value === String(value));
      if (option) return this.optionLabel(option);
    }
    if (typeof value === 'boolean') return this.i18n.t(value ? 'common.yes' : 'common.no');
    return String(value);
  }

  private groupKey(row: T, column: GridColumn<T>): string {
    const value = this.raw(row, column);
    return value === null || value === undefined ? '' : String(value);
  }

  private matches(row: T, column: GridColumn<T>, value: string): boolean {
    const cell = this.raw(row, column);
    switch (column.filter) {
      case 'select':
      case 'boolean':
        return String(cell) === value;
      case 'number':
        return Number(cell) === Number(value);
      case 'date': {
        const [from, to] = value.split('|');
        const day = String(cell ?? '').slice(0, 10);
        return (!from || day >= from) && (!to || day <= to);
      }
      default:
        return this.text(row, column).toLocaleLowerCase().includes(value.toLocaleLowerCase());
    }
  }

  protected optionsFor(column: GridColumn<T>): SelectOption<string>[] {
    return [{ value: '', label: this.i18n.t('grid.all') }, ...(column.options ?? []).map((o) => ({ value: o.value, label: this.optionLabel(o) }))];
  }

  protected dateFilter(field: string): DateRange | null {
    const [from, to] = (this.filters()[field] ?? '').split('|');
    return from || to ? { from: from || null, to: to || null } : null;
  }

  protected setDateFilter(field: string, range: DateRange | null): void {
    this.setFilter(field, range && (range.from || range.to) ? `${range.from ?? ''}|${range.to ?? ''}` : '');
  }

  protected numberFilter(field: string): number | null {
    const value = this.filters()[field];
    return value === undefined || value === '' ? null : Number(value);
  }

  protected sortBy(column: GridColumn<T>): void {
    if (column.sortable === false) return;
    if (this.sortField() === column.field) {
      if (this.sortOrder() === 1) {
        this.sortOrder.set(-1);
      } else {
        this.sortField.set(null);
        this.sortOrder.set(1);
      }
    } else {
      this.sortField.set(column.field);
      this.sortOrder.set(1);
    }
    this.changed();
  }

  protected ariaSort(column: GridColumn<T>): 'ascending' | 'descending' | 'none' | null {
    if (column.sortable === false) return null;
    if (this.sortField() !== column.field) return 'none';
    return this.sortOrder() === 1 ? 'ascending' : 'descending';
  }

  private typingTimer: ReturnType<typeof setTimeout> | undefined;

  protected setSearch(value: string): void {
    this.search.set(value);
    this.changedSoon();
  }

  protected setFilter(field: string, value: string): void {
    if ((this.filters()[field] ?? '') === value) return;
    this.filters.update((f) => ({ ...f, [field]: value }));
    const column = this.allColumns().find((c) => c.field === field);
    if (column?.filter === 'text' || column?.filter === 'number') this.changedSoon();
    else this.changed();
  }

  /** While typing: the client view updates at once, a server list is asked once typing pauses. */
  private changedSoon(): void {
    clearTimeout(this.typingTimer);
    this.first.set(0);
    this.typingTimer = setTimeout(() => this.emitState(), this.server() ? 300 : 0);
  }

  protected setGroup(field: string | null): void {
    this.groupBy.set(field);
    this.collapsed.set(new Set());
    this.changed();
  }

  protected toggleGroup(key: string): void {
    this.collapsed.update((set) => {
      const next = new Set(set);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  // ---- Columns: show / hide, order, width (remembered on this device) ---------------------------

  protected toggleColumn(field: string, visible: boolean): void {
    this.hiddenColumns.update((set) => {
      const next = new Set(set);
      if (visible) next.delete(field);
      else next.add(field);
      return next;
    });
    this.savePrefs();
  }

  protected dropColumn(event: CdkDragDrop<unknown>): void {
    const order = this.orderedColumns().map((c) => c.field);
    moveItemInArray(order, event.previousIndex, event.currentIndex);
    this.columnOrder.set(order);
    this.savePrefs();
  }

  /** Alt + Up / Down on a column in the picker moves it. */
  protected moveColumn(event: KeyboardEvent, index: number): void {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    const order = this.orderedColumns().map((c) => c.field);
    const target = index + (event.key === 'ArrowUp' ? -1 : 1);
    if (target < 0 || target >= order.length) return;
    moveItemInArray(order, index, target);
    this.columnOrder.set(order);
    this.savePrefs();
    const items = (event.currentTarget as HTMLElement).parentElement?.children;
    queueMicrotask(() => (items?.[target]?.querySelector('input') as HTMLElement | null)?.focus());
  }

  protected resetColumns(): void {
    try {
      localStorage.removeItem(this.prefsKey(this.gridId()));
    } catch {
      /* private mode */
    }
    this.columnOrder.set(this.allColumns().map((c) => c.field));
    this.widths.set({});
    this.hiddenColumns.set(new Set(this.allColumns().filter((c) => c.hidden).map((c) => c.field)));
  }

  protected width(column: GridColumn<T>): string | null {
    const px = this.widths()[column.field];
    return px ? `${px}px` : (column.width ?? null);
  }

  private stopResize?: () => void;

  /** Drag the header edge to resize; the pointer is captured until release. */
  protected startResize(event: PointerEvent, column: GridColumn<T>): void {
    event.preventDefault();
    event.stopPropagation();
    const th = (event.target as HTMLElement).closest('th')!;
    const start = event.clientX;
    const startWidth = th.getBoundingClientRect().width;
    const sign = this.theme.rtl() ? -1 : 1;
    const move = (e: PointerEvent) => this.setWidth(column.field, startWidth + sign * (e.clientX - start));
    const up = () => {
      this.stopResize?.();
      this.savePrefs();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
    this.stopResize = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      this.stopResize = undefined;
    };
  }

  /** Arrow keys on the resize handle (a focusable separator) change the width by 16px. */
  protected resizeByKey(event: KeyboardEvent, column: GridColumn<T>): void {
    const grow = this.theme.rtl() ? 'ArrowLeft' : 'ArrowRight';
    const shrink = grow === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
    if (event.key !== grow && event.key !== shrink) return;
    event.preventDefault();
    event.stopPropagation();
    const th = (event.target as HTMLElement).closest('th')!;
    this.setWidth(column.field, th.getBoundingClientRect().width + (event.key === grow ? 16 : -16));
    this.savePrefs();
  }

  protected currentWidth(column: GridColumn<T>): number {
    return this.widths()[column.field] ?? 0;
  }

  private setWidth(field: string, px: number): void {
    this.widths.update((w) => ({ ...w, [field]: Math.round(Math.max(MIN_WIDTH, px)) }));
  }

  private prefsKey(id: string): string {
    return `mk.grid.${id}`;
  }

  private readPrefs(id: string): ColumnPrefs | null {
    try {
      const raw = readLocal(this.prefsKey(id));
      return raw ? (JSON.parse(raw) as ColumnPrefs) : null;
    } catch {
      return null;
    }
  }

  private savePrefs(): void {
    const prefs: ColumnPrefs = { order: this.columnOrder(), widths: this.widths(), hidden: [...this.hiddenColumns()] };
    writeLocal(this.prefsKey(this.gridId()), JSON.stringify(prefs));
  }

  // ---- Keyboard: one tab stop, arrows between cells (WAI-ARIA APG grid) ------------------------

  protected isFocusCell(row: number, column: number): boolean {
    const [r, c] = this.focusCell();
    return r === row && c === column;
  }

  protected onGridKeydown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement;
    const cell = target.closest<HTMLElement>('[data-cell]');
    if (!cell) return;
    // Keys typed into a control inside a cell stay with that control.
    if (target !== cell && (target.matches('input, textarea, select, [role="combobox"]') || event.key === ' ')) return;
    const table = cell.closest('table')!;
    const rows = [...table.querySelectorAll<HTMLElement>('tr[data-row]')];
    const rowEl = cell.closest('tr')!;
    let r = rows.indexOf(rowEl);
    const cellsOf = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>('[data-cell]')];
    let c = cellsOf(rowEl).indexOf(cell);
    const forward = this.theme.rtl() ? 'ArrowLeft' : 'ArrowRight';
    const back = forward === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
    const page = 10;
    switch (event.key) {
      case forward:
        c++;
        break;
      case back:
        c--;
        break;
      case 'ArrowDown':
        r++;
        break;
      case 'ArrowUp':
        r--;
        break;
      case 'PageDown':
        r += page;
        break;
      case 'PageUp':
        r -= page;
        break;
      case 'Home':
        if (event.ctrlKey) r = 0;
        c = 0;
        break;
      case 'End':
        if (event.ctrlKey) r = rows.length - 1;
        c = Number.MAX_SAFE_INTEGER;
        break;
      case 'Enter':
      case 'F2': {
        if (target !== cell) return;
        const widget = cell.querySelector<HTMLElement>('button, a[href], input, [tabindex="0"]');
        if (widget && event.key === 'F2') {
          widget.focus();
          event.preventDefault();
        } else if (cell.dataset['cell'] === 'header') {
          cell.querySelector<HTMLElement>('.sort')?.click();
          event.preventDefault();
        } else if (cell.dataset['cell'] === 'group') {
          cell.querySelector<HTMLElement>('.group-toggle')?.click();
          event.preventDefault();
        } else if (event.key === 'Enter' && rowEl.dataset['row'] === 'data') {
          rowEl.click();
          event.preventDefault();
        }
        return;
      }
      case ' ':
        if (target === cell && this.selectable() && rowEl.dataset['row'] === 'data') {
          cell.closest('tr')?.querySelector<HTMLInputElement>('.select-cell input')?.click();
          event.preventDefault();
        }
        return;
      case 'Escape':
        if (target !== cell) {
          cell.focus();
          event.preventDefault();
        }
        return;
      default:
        return;
    }
    event.preventDefault();
    r = Math.max(0, Math.min(rows.length - 1, r));
    const nextRow = rows[r];
    const nextCells = cellsOf(nextRow);
    c = Math.max(0, Math.min(nextCells.length - 1, c));
    this.focusCell.set([Number(nextRow.getAttribute('aria-rowindex') ?? r + 1) - 1, c]);
    nextCells[c]?.focus();
    nextCells[c]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  /** Clicking or tabbing into a cell makes it the tab stop. */
  protected onGridFocusIn(event: FocusEvent): void {
    const cell = (event.target as HTMLElement).closest<HTMLElement>('[data-cell]');
    if (!cell) return;
    const table = cell.closest('table')!;
    const rows = [...table.querySelectorAll<HTMLElement>('tr[data-row]')];
    const rowEl = cell.closest('tr')!;
    const r = Number(rowEl.getAttribute('aria-rowindex') ?? rows.indexOf(rowEl) + 1) - 1;
    const c = [...rowEl.querySelectorAll<HTMLElement>('[data-cell]')].indexOf(cell);
    if (r >= 0 && c >= 0) this.focusCell.set([r, c]);
  }

  /** The grid row of a body entry (row 0 is the header; the filter row is not a grid row). */
  protected rowIndex(entryIndex: number): number {
    return entryIndex + 1;
  }

  // ---- Paging, state, saved filters, export ----------------------------------------------------

  protected onPage(event: PageChange): void {
    this.rowsPerPage.set(event.pageSize);
    this.first.set((event.page - 1) * event.pageSize);
    this.emitState();
    this.host.querySelector('.table-wrap')?.scrollTo?.({ top: 0 });
  }

  private emitState(): void {
    const state = this.state();
    this.stateChange.emit(state);
    this.source()?.onState(state);
  }

  protected phonePage(delta: number): void {
    const next = Math.max(0, this.first() + delta * this.rowsPerPage());
    if (next < this.total()) {
      this.first.set(next);
      this.emitState();
    }
  }

  protected onRetry(): void {
    this.retry.emit();
    void this.source()?.reload();
  }

  protected open(row: T): void {
    if (this.clickable()) this.rowClick.emit(row);
  }

  protected align(column: GridColumn<T>): string {
    return column.align ?? (column.type === 'number' || column.type === 'money' ? 'end' : 'start');
  }

  protected clearCriteria(): void {
    this.search.set('');
    this.filters.set({});
    this.changed();
  }

  private changed(): void {
    this.first.set(0);
    this.emitState();
  }

  /** Applies a saved or given state; `emit` reports it (a server list then queries). */
  protected apply(state: Partial<GridState>, emit = true): void {
    this.search.set(state.search ?? '');
    this.filters.set(state.filters ?? {});
    this.sortField.set(state.sortField ?? null);
    this.sortOrder.set(state.sortOrder ?? 1);
    this.groupBy.set(state.groupBy ?? null);
    this.showFilters.set(Object.values(state.filters ?? {}).some(Boolean));
    this.first.set(0);
    if (emit) this.emitState();
  }

  protected async saveCurrent(event?: Event): Promise<void> {
    event?.preventDefault();
    const store = this.store();
    const name = this.newFilterName().trim();
    if (!store || !name) return;
    const { search, filters, sortField, sortOrder, groupBy } = this.state();
    await store.save(this.gridId(), name, { search, filters, sortField, sortOrder, groupBy }, {
      isShared: this.newFilterShared(),
      isDefault: this.newFilterDefault(),
    });
    this.saved.set(await store.list(this.gridId()));
    this.newFilterName.set('');
    this.newFilterShared.set(false);
    this.newFilterDefault.set(false);
    this.savingFilter.set(false);
  }

  protected async removeFilter(filter: SavedFilter): Promise<void> {
    const store = this.store();
    if (!store) return;
    await store.remove(this.gridId(), filter.id);
    this.saved.set(await store.list(this.gridId()));
  }

  private exportAs(format: ExportFormat): void {
    this.exportFn()?.({ format, rows: this.view(), columns: this.visibleColumns(), state: this.state() });
  }

  protected readonly cellTemplateFor = (field: string) => this.cells().get(field) ?? null;
  protected readonly titleColumn = computed(() => this.visibleColumns().find((c) => c.mobile === 'title') ?? this.visibleColumns()[0]);
  protected readonly statusColumn = computed(() => this.visibleColumns().find((c) => c.mobile === 'status') ?? null);
  protected readonly subtitleColumns = computed(() => this.visibleColumns().filter((c) => c.mobile === 'subtitle'));
  protected readonly metaColumns = computed(() => this.visibleColumns().filter((c) => c.mobile === 'meta'));
  protected readonly trackEntry = (index: number, entry: Entry<T>) => (entry.kind === 'group' ? `g:${entry.group.key}` : (this.key(entry.row) ?? index));
}

function compare(a: unknown, b: unknown, locale: string): number {
  if (a === b) return 0;
  if (a === null || a === undefined || a === '') return 1;
  if (b === null || b === undefined || b === '') return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return a ? -1 : 1;
  return String(a).localeCompare(String(b), locale, { numeric: true, sensitivity: 'base' });
}
