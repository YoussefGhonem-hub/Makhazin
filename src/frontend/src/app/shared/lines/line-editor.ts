import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Directive,
  ElementRef,
  Injector,
  TemplateRef,
  afterNextRender,
  booleanAttribute,
  computed,
  contentChildren,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { AbstractControl, FormArray, FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import type { ItemDto } from '../../core/api/api-inventory.types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { currencyDecimals, roundTo } from '../../core/i18n/format';
import { I18n } from '../../core/i18n/i18n.service';
import { AmountPipe, NumberPipe, QuantityPipe, RatePipe, TranslatePipe } from '../../core/i18n/pipes';
import { LayoutService } from '../../core/theme/layout.service';
import { ThemeService } from '../../core/theme/theme.service';
import { ItemPicker, UnitPicker, type ItemScan } from '../pickers/item-picker';
import { TaxCodePicker } from '../pickers/money-pickers';
import { AccountPicker, DimensionPicker, WarehousePicker } from '../pickers/pickers';
import { SensitiveFields } from '../security/sensitive';
import { MkButton, MkIconButton } from '../ui/button';
import { Icon } from '../ui/icon/icon';
import { uniqueId } from '../ui/ids';
import { MkInput } from '../ui/input';
import { MkNumberInput } from '../ui/number-input';
import { MkSelect } from '../ui/select';
import { MkTooltip } from '../ui/tooltip';
import type { LineChange, LineColumn, LineContext, LineItemEvent } from './line-editor.types';
import { isBlankValue } from './line-math';

/** A custom cell: `<ng-template mkLineCell="batch" let-line let-index="index" let-readonly="readonly">…</ng-template>`. */
@Directive({ selector: 'ng-template[mkLineCell]' })
export class LineCell {
  readonly mkLineCell = input.required<string>();
  readonly template = inject(TemplateRef<{ $implicit: FormGroup; index: number; readonly: boolean }>);
}

/** What takes the focus inside an editable cell. */
const FOCUSABLE = 'input:not([type="hidden"]):not([tabindex="-1"]):not([disabled]), textarea:not([disabled]), button[role="combobox"]:not([disabled])';

/**
 * The lines of a document (DESIGN §10.2), generalised from the P3 sample: item lines (item, unit,
 * quantity, price, discount, tax) and account lines (journal and voucher debit / credit), or any
 * other column set (`LineColumn[]` per document; presets in line-presets.ts).
 *
 * - **Keyboard (SPEC §14):** Tab and Enter move along the row, and past the last cell of the last
 *   line add a line; Up / Down move to the same column in the line above or below, Left / Right to
 *   the next cell once the caret is at the edge (mirrored in Arabic); Ctrl+Enter inserts a line,
 *   Ctrl+D duplicates it, Ctrl+Delete deletes it. Choosing in a picker moves on to the next cell.
 * - **Items:** a line that takes an item (chosen, typed or scanned) calls `onItem` so the page fills
 *   unit, price and tax (without it: the unit and quantity of the scan, the item's name).
 * - **Computed** columns (`value`) and the sticky **totals** row (`total`; debit and credit columns
 *   show whether the entry balances) follow every keystroke.
 * - **Errors:** a cell with an error is outlined and its message shows under the line; server errors
 *   for the line that no control holds (`lines.3`, `lines.3.stock` from `serverErrorPaths`) too.
 * - **Read-only** (a posted document): values as text, no tools.
 * - **Phones:** one card per line, labelled fields, the totals stuck to the bottom.
 * - **Sensitive** columns (cost, margin) hide without the permission, or when the server's lines
 *   (`records`) do not carry the field.
 *
 * ```html
 * <mk-line-editor [lines]="form.controls.lines" [columns]="columns()" [newLine]="newLine" [context]="{ companyId, currency, date }" [onItem]="fillItem" [serverErrors]="lineErrors()" [readonly]="!editable()" />
 * ```
 */
@Component({
  selector: 'mk-line-editor',
  imports: [
    NgTemplateOutlet,
    ReactiveFormsModule,
    TranslatePipe,
    AmountPipe,
    NumberPipe,
    QuantityPipe,
    RatePipe,
    Icon,
    MkButton,
    MkIconButton,
    MkTooltip,
    MkInput,
    MkNumberInput,
    MkSelect,
    ItemPicker,
    UnitPicker,
    AccountPicker,
    TaxCodePicker,
    DimensionPicker,
    WarehousePicker,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './line-editor.html',
  styleUrl: './line-editor.scss',
})
export class LineEditor<L extends FormGroup = FormGroup> {
  protected readonly layout = inject(LayoutService);
  private readonly theme = inject(ThemeService);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly sensitive = inject(SensitiveFields);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  readonly lines = input.required<FormArray<L>>();
  readonly columns = input.required<readonly LineColumn<L>[]>();
  /** A blank line (added at the end, inserted, or kept when the last one is deleted). */
  readonly newLine = input.required<() => L>();
  /** A copy of a line for Duplicate (default: a new line with the same values and no id). */
  readonly copyLine = input<((line: L) => L) | null>(null);
  readonly readonly = input(false, { transform: booleanAttribute });
  readonly context = input<LineContext>({});
  readonly titleKey = input('lines.title');
  /** Fills a line that took an item: unit, price, tax (`await`ed before the focus moves on). */
  readonly onItem = input<((event: LineItemEvent<L>) => void | Promise<void>) | null>(null);
  /** Field errors of a failed save by form path (`serverErrorPaths(error)`); those of the lines show on them. */
  readonly serverErrors = input<Record<string, string>>({});
  /** The form path of the lines (`lines`), for the server errors. */
  readonly arrayPath = input('lines');
  /** The server's lines (DTOs), so a sensitive column hides when they do not carry its field. */
  readonly records = input<readonly object[] | null>(null);
  /** A line counts as blank (not saved, no new line after it) when this says so. */
  readonly isBlank = input<((line: L) => boolean) | null>(null);
  /** After a scan into the last line, add a line and put the cursor in its item cell (receiving, counting). */
  readonly scanAddsLine = input(false, { transform: booleanAttribute });

  /** A cell changed (by the user or the page; not the changes `onItem` makes). */
  readonly cellChange = output<LineChange<L>>();
  readonly lineAdded = output<number>();
  readonly lineRemoved = output<number>();

  private readonly cellTemplates = contentChildren(LineCell);
  protected readonly custom = computed(() => new Map(this.cellTemplates().map((c) => [c.mkLineCell(), c.template])));
  protected readonly id = uniqueId('mk-lines');

  /** Bumped on every change of the lines, so computed cells, totals and errors re-read the form. */
  private readonly tick = signal(0);
  private readonly watched = new Map<AbstractControl, Subscription>();
  private readonly pendingScans = new Map<number, ItemScan>();
  private silent = false;

  protected readonly visibleColumns = computed(() =>
    this.columns().filter((c) => !c.sensitive || this.sensitive.shown(c.sensitive, c.field, this.records())),
  );
  protected readonly controls = computed(() => {
    this.tick();
    return [...this.list()];
  });
  protected readonly currency = computed(() => this.context().currency ?? null);
  protected readonly moneyDecimals = computed(() => currencyDecimals(this.currency()));
  protected readonly hasTotals = computed(() => this.visibleColumns().some((c) => c.total));
  /** Wide enough for every column (a column without a width gets 160px), so the table scrolls rather than squeezing a description. */
  protected readonly minWidth = computed(() => {
    let width = 36 + (this.readonly() ? 0 : 76);
    for (const column of this.visibleColumns()) {
      const px = /^(\d+(?:\.\d+)?)px$/.exec(column.width ?? '');
      width += px ? Number(px[1]) : 160;
    }
    return Math.max(width, 640);
  });

  /** The totals row: per `total` column, the sum over the lines. */
  protected readonly totals = computed<Record<string, number>>(() => {
    this.tick();
    const sums: Record<string, number> = {};
    const lines = this.list();
    for (const column of this.visibleColumns()) {
      if (!column.total) continue;
      let sum = 0;
      lines.forEach((line, i) => (sum += Number(this.raw(line, column, i)) || 0));
      sums[column.field] = column.kind === 'money' || column.format === 'money' ? roundTo(sum, this.moneyDecimals()) : roundTo(sum, 6);
    }
    return sums;
  });

  /** Debit − credit when the columns carry both sides (journals, vouchers); null otherwise. */
  protected readonly difference = computed<number | null>(() => {
    const debit = this.visibleColumns().find((c) => c.balance === 'debit');
    const credit = this.visibleColumns().find((c) => c.balance === 'credit');
    if (!debit || !credit) return null;
    const sums = this.totals();
    return roundTo((sums[debit.field] ?? 0) - (sums[credit.field] ?? 0), this.moneyDecimals());
  });

  constructor() {
    effect((onCleanup) => {
      const lines = this.lines();
      const subscription = lines.events.subscribe(() => {
        this.tick.update((n) => n + 1);
        untracked(() => this.watchLines(lines));
      });
      untracked(() => {
        this.watchLines(lines);
        this.tick.update((n) => n + 1);
      });
      onCleanup(() => subscription.unsubscribe());
    });
    // Arrows and Ctrl shortcuts before the cell's own control (a number input would step); Enter and
    // Tab after it (a picker that took the Enter has handled it).
    const capture = (event: KeyboardEvent) => this.onKeyCapture(event);
    const bubble = (event: KeyboardEvent) => this.onKey(event);
    this.host.addEventListener('keydown', capture, true);
    this.host.addEventListener('keydown', bubble);
    inject(DestroyRef).onDestroy(() => {
      this.host.removeEventListener('keydown', capture, true);
      this.host.removeEventListener('keydown', bubble);
      for (const s of this.watched.values()) s.unsubscribe();
    });
  }

  /** The entry balances (and is not empty). */
  protected readonly balanced = computed(() => {
    const debit = this.visibleColumns().find((c) => c.balance === 'debit');
    return this.difference() === 0 && !!debit && (this.totals()[debit.field] ?? 0) > 0;
  });

  /** The lines, typed (FormArray's own typing loses the generic). */
  private list(): L[] {
    return this.lines().controls as unknown as L[];
  }

  private lineAt(index: number): L | undefined {
    return this.list()[index];
  }

  // ---- Cells ---------------------------------------------------------------------------------

  protected ctl(line: L, field: string): FormControl {
    return line.get(field) as FormControl;
  }

  protected cellId(index: number, column: LineColumn<L>): string {
    return `${this.id}-${index}-${column.field}`;
  }

  protected label(column: LineColumn<L>, index: number): string {
    return `${this.i18n.t(column.headerKey)} ${index + 1}`;
  }

  protected isReadonly(column: LineColumn<L>, line: L, index: number): boolean {
    if (this.readonly() || column.kind === 'computed') return true;
    return typeof column.readonly === 'function' ? column.readonly(line, index) : !!column.readonly;
  }

  protected decimals(column: LineColumn<L>, line: L, index: number): number {
    if (typeof column.decimals === 'function') return column.decimals(line, index);
    if (typeof column.decimals === 'number') return column.decimals;
    switch (column.kind) {
      case 'money':
        return this.moneyDecimals();
      case 'quantity':
        return 6;
      case 'rate':
        return 8;
      case 'percent':
        return 2;
      default:
        return column.format === 'money' ? this.moneyDecimals() : 2;
    }
  }

  /** A cell's value: the control's, or the computed one. */
  protected raw(line: L, column: LineColumn<L>, index: number): unknown {
    if (column.value) return column.value(line, index);
    return line.get(column.field)?.value ?? null;
  }

  protected computedValue(line: L, column: LineColumn<L>, index: number): unknown {
    this.tick();
    return this.raw(line, column, index);
  }

  protected isNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
  }

  protected invalid(line: L, column: LineColumn<L>): boolean {
    this.tick();
    const control = line.get(column.field);
    return !!control && control.invalid && (control.touched || control.dirty);
  }

  /** The messages under a line: its controls' errors, then the server's errors no control holds. */
  protected lineErrors(line: L, index: number): string[] {
    this.tick();
    const messages: string[] = [];
    for (const column of this.visibleColumns()) {
      const control = line.get(column.field);
      if (control?.errors && control.invalid && (control.touched || control.dirty)) {
        messages.push(`${this.i18n.t(column.headerKey)}: ${this.errors.control(control.errors)}`);
      }
    }
    const prefix = `${this.arrayPath()}.${index}`;
    for (const [path, code] of Object.entries(this.serverErrors())) {
      if (path !== prefix && !path.startsWith(prefix + '.')) continue;
      const field = path.slice(prefix.length + 1);
      if (field && line.get(field)?.errors?.['server']) continue;
      messages.push(this.errors.field(code));
    }
    return messages;
  }

  protected optionLabel(column: LineColumn<L>, value: unknown): string {
    return column.options?.find((o) => o.value === value)?.label ?? '';
  }

  protected template(field: string): TemplateRef<unknown> | null {
    return this.custom().get(field) ?? null;
  }

  protected blank(line: L | undefined): boolean {
    if (!line) return true;
    const given = this.isBlank();
    if (given) return given(line);
    return this.visibleColumns()
      .filter((c) => c.kind !== 'computed' && line.get(c.field))
      .every((c) => isBlankValue(line.get(c.field)?.value));
  }

  // ---- Lines ---------------------------------------------------------------------------------

  /** Adds a blank line at `index` (default: the end) and puts the cursor in its first cell. */
  add(index = this.lines().length, focusColumn = 0): void {
    const line = this.newLine()();
    this.lines().insert(index, line);
    this.lines().markAsDirty();
    this.lineAdded.emit(index);
    this.focusLater(index, focusColumn);
  }

  duplicate(index: number): void {
    const source = this.lineAt(index);
    if (!source) return;
    const copy = this.copyLine()?.(source) ?? this.copyOf(source);
    this.lines().insert(index + 1, copy);
    this.lines().markAsDirty();
    this.lineAdded.emit(index + 1);
    this.focusLater(index + 1, 0);
  }

  remove(index: number, focusColumn = 0): void {
    if (index < 0 || index >= this.lines().length) return;
    this.lines().removeAt(index);
    this.lines().markAsDirty();
    this.pendingScans.delete(index);
    this.lineRemoved.emit(index);
    if (this.lines().length) this.focusLater(Math.min(index, this.lines().length - 1), focusColumn);
  }

  private copyOf(source: L): L {
    const copy = this.newLine()();
    const values = { ...(source.getRawValue() as Record<string, unknown>) };
    delete values['id'];
    copy.patchValue(values);
    return copy;
  }

  // ---- Items ---------------------------------------------------------------------------------

  protected onScanned(index: number, scan: ItemScan): void {
    this.pendingScans.set(index, scan);
  }

  protected async onItemPicked(line: L, index: number, item: ItemDto | null): Promise<void> {
    const scan = this.pendingScans.get(index) ?? null;
    this.pendingScans.delete(index);
    if (!item) return;
    this.silent = true;
    try {
      const fill = this.onItem();
      if (fill) await fill({ line, index, item, scan });
      else this.defaultFill(line, item, scan);
    } finally {
      this.silent = false;
    }
    this.tick.update((n) => n + 1);
    const last = index === this.lines().length - 1;
    if (scan && this.scanAddsLine() && last) {
      const itemColumn = this.editableColumns(line, index).findIndex((c) => c.kind === 'item');
      this.add(this.lines().length, Math.max(itemColumn, 0));
    } else {
      this.advanceFrom(index, 'item');
    }
  }

  /** Without `onItem`: the scan's unit (else the item's sales or base unit), its quantity, the item's name. */
  private defaultFill(line: L, item: ItemDto, scan: ItemScan | null): void {
    const unit = line.get('unitId');
    if (unit) unit.setValue(scan?.unitId ?? item.salesUnitId ?? item.baseUnitId);
    const quantity = line.get('quantity');
    if (quantity && (scan?.quantity || !quantity.value)) quantity.setValue(scan?.quantity ?? 1);
    const description = line.get('description');
    if (description && !description.value) description.setValue(this.i18n.name(item));
  }

  /** A picker took a choice: on to the next cell. */
  protected picked(index: number, field: string): void {
    this.advanceFrom(index, field);
  }

  private advanceFrom(index: number, field: string): void {
    afterNextRender(
      () => {
        const row = this.rowElements()[index];
        if (!row) return;
        const cells = this.cellElements(row);
        const at = cells.findIndex((c) => c.dataset['edit'] === field);
        this.move(index, at, 'next');
      },
      { injector: this.injector },
    );
  }

  // ---- Keyboard ------------------------------------------------------------------------------

  private onKeyCapture(event: KeyboardEvent): void {
    const position = this.position(event.target as HTMLElement);
    if (!position || this.readonly()) return;
    const target = event.target as HTMLElement;
    const open = target.getAttribute('aria-expanded') === 'true';
    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && !event.altKey && !event.shiftKey) {
      const key = event.key.toLowerCase();
      if (key === 'enter') return this.handled(event, () => this.add(position.row + 1, 0));
      if (key === 'd') return this.handled(event, () => this.duplicate(position.row));
      if (key === 'delete') return this.handled(event, () => this.remove(position.row, position.col));
      return;
    }
    if (event.altKey || ctrl || event.shiftKey || open) return;
    switch (event.key) {
      case 'ArrowUp':
        return this.handled(event, () => this.focusAt(position.row - 1, position.col));
      case 'ArrowDown':
        return this.handled(event, () => this.focusAt(position.row + 1, position.col));
      case 'ArrowLeft':
      case 'ArrowRight': {
        if (!this.atEdge(target, event.key)) return;
        const towardsNext = (event.key === 'ArrowLeft') === this.theme.rtl();
        return this.handled(event, () => this.move(position.row, position.col, towardsNext ? 'next' : 'previous', false));
      }
    }
  }

  private onKey(event: KeyboardEvent): void {
    if (event.defaultPrevented || this.readonly()) return;
    const target = event.target as HTMLElement;
    const position = this.position(target);
    if (!position) return;
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey;
    if (event.key === 'Enter' && plain && !event.shiftKey && target instanceof HTMLInputElement) {
      event.preventDefault();
      this.move(position.row, position.col, 'next');
    } else if (event.key === 'Tab' && plain && !event.shiftKey) {
      const rows = this.rowElements();
      const last = position.row === rows.length - 1 && position.col === this.cellElements(rows[position.row]).length - 1;
      if (last && !this.blank(this.lineAt(position.row))) {
        event.preventDefault();
        this.add();
      }
    }
  }

  private handled(event: KeyboardEvent, run: () => void): void {
    event.preventDefault();
    event.stopPropagation();
    run();
  }

  /** Whether the caret sits at the edge an arrow points to (inputs keep their arrows otherwise). */
  private atEdge(target: HTMLElement, key: string): boolean {
    if (!(target instanceof HTMLInputElement) || target.selectionStart === null) return true;
    const rtl = getComputedStyle(target).direction === 'rtl';
    const towardsStart = (key === 'ArrowLeft') !== rtl;
    const { selectionStart: start, selectionEnd: end, value } = target;
    if (start !== end) return false;
    return towardsStart ? start === 0 : start === value.length;
  }

  /** Moves to the next or previous editable cell; past the last cell of the last line, adds a line. */
  private move(row: number, col: number, direction: 'next' | 'previous', addAtEnd = true): void {
    const rows = this.rowElements();
    if (!rows[row]) return;
    const cells = this.cellElements(rows[row]);
    if (direction === 'next') {
      if (col + 1 < cells.length) this.focusAt(row, col + 1);
      else if (row + 1 < rows.length) this.focusAt(row + 1, 0);
      else if (addAtEnd && !this.blank(this.lineAt(row))) this.add();
    } else if (col > 0) {
      this.focusAt(row, col - 1);
    } else if (row > 0) {
      this.focusAt(row - 1, this.cellElements(rows[row - 1]).length - 1);
    }
  }

  private focusAt(row: number, col: number): void {
    const rows = this.rowElements();
    const element = rows[row];
    if (!element) return;
    const cells = this.cellElements(element);
    const cell = cells[Math.max(0, Math.min(col, cells.length - 1))];
    const focusable = cell?.querySelector<HTMLElement>(FOCUSABLE);
    focusable?.focus();
    if (focusable instanceof HTMLInputElement) focusable.select();
    focusable?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  private focusLater(row: number, col: number): void {
    afterNextRender(() => this.focusAt(row, col), { injector: this.injector });
  }

  private position(target: HTMLElement | null): { row: number; col: number } | null {
    const cell = target?.closest<HTMLElement>('[data-edit]');
    const row = cell?.closest<HTMLElement>('[data-line]');
    if (!cell || !row || !this.host.contains(row)) return null;
    return { row: Number(row.dataset['line']), col: this.cellElements(row).indexOf(cell) };
  }

  private rowElements(): HTMLElement[] {
    return [...this.host.querySelectorAll<HTMLElement>('[data-line]')];
  }

  private cellElements(row: HTMLElement): HTMLElement[] {
    return [...row.querySelectorAll<HTMLElement>('[data-edit]')];
  }

  private editableColumns(line: L, index: number): LineColumn<L>[] {
    return this.visibleColumns().filter((c) => !this.isReadonly(c, line, index));
  }

  // ---- Changes -------------------------------------------------------------------------------

  /** Reports the user's changes per cell (`cellChange`), subscribing to the controls of new lines. */
  private watchLines(lines: FormArray<L>): void {
    const controls = lines.controls as unknown as L[];
    const current = new Set<AbstractControl>(controls);
    for (const [line, subscription] of this.watched) {
      if (!current.has(line)) {
        subscription.unsubscribe();
        this.watched.delete(line);
      }
    }
    for (const line of controls) {
      if (this.watched.has(line)) continue;
      const subscription = new Subscription();
      for (const [field, control] of Object.entries(line.controls as Record<string, AbstractControl>)) {
        subscription.add(
          control.valueChanges.subscribe((value) => {
            if (this.silent) return;
            const index = this.list().indexOf(line);
            if (index >= 0) this.cellChange.emit({ line, index, field, value });
          }),
        );
      }
      this.watched.set(line, subscription);
    }
  }
}
