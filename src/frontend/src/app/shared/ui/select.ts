import { CdkVirtualScrollViewport, ScrollingModule } from '@angular/cdk/scrolling';
import { OverlayRef, createFlexibleConnectedPositionStrategy, createOverlayRef, createRepositionScrollStrategy } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';
import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  TemplateRef,
  ViewContainerRef,
  booleanAttribute,
  computed,
  contentChild,
  effect,
  forwardRef,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { NG_VALUE_ACCESSOR } from '@angular/forms';
import { TranslatePipe } from '../../core/i18n/pipes';
import { ThemeService } from '../../core/theme/theme.service';
import { uniqueId } from './ids';
import { ValueControl } from './control';
import { Icon } from './icon/icon';
import { leave } from './overlay-motion';
import { MkOptionTemplate, MkSelectedTemplate, SelectOption, firstEnabled, matchesSearch, moveIndex, normalizeSearch } from './options';
import { BELOW_START } from './popover';
import { MkSpinner } from './spinner';

type Row<T> = { kind: 'group'; label: string } | { kind: 'option'; option: SelectOption<T>; index: number };

/** Lists longer than this scroll virtually (only the visible rows are in the page). */
const VIRTUAL_FROM = 80;

/**
 * A select (WAI-ARIA APG select-only combobox; with `filter`, a combobox with a search box in the
 * list). One value, or several with `multiple` (checkboxes, the list stays open). `clearable` adds
 * a clear button; `search` loads options from the server as the user types; long lists scroll
 * virtually; `<ng-template mkOption let-option>` changes how options look.
 *
 * Keyboard: Down / Up / Enter / Space open; in the list Down / Up / Home / End / Page Up / Page Down
 * move, Enter (and Space without a search box) chooses, Escape closes, typing jumps to a match (with
 * `search`, typing on the closed select opens it and searches for the typed text).
 * `<ng-template mkSelected let-option>` changes how the chosen option shows in the closed select.
 *
 * ```html
 * <mk-select inputId="branch" formControlName="branchId" [options]="branches()" filter clearable />
 * <mk-select [(value)]="roles" [options]="roleOptions()" multiple />
 * ```
 */
@Component({
  selector: 'mk-select',
  imports: [ScrollingModule, NgTemplateOutlet, Icon, TranslatePipe, MkSpinner],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => MkSelect), multi: true }],
  host: { class: 'mk-select' },
  template: `
    <div class="mk-field-box trigger-box" [class.is-disabled]="isDisabled()" [class.is-invalid]="invalid()" [class.open]="open()">
      <button
        #trigger
        type="button"
        class="trigger"
        role="combobox"
        aria-haspopup="listbox"
        [id]="inputId()"
        [disabled]="isDisabled()"
        [attr.aria-expanded]="open()"
        [attr.aria-controls]="open() ? listId : null"
        [attr.aria-activedescendant]="open() && !filter() && activeIndex() >= 0 ? optionId(activeIndex()) : null"
        [attr.aria-label]="ariaLabel()"
        [attr.aria-labelledby]="ariaLabel() ? null : labelledBy()"
        [attr.aria-describedby]="describedBy()"
        [attr.aria-invalid]="invalid() || null"
        (click)="toggle()"
        (keydown)="onTriggerKeydown($event)"
        (blur)="onBlur($event)"
      >
        @if (multiple() && selectedOptions().length) {
          <span class="chips">
            @for (option of selectedOptions().slice(0, maxChips()); track $index) {
              <span class="chip">{{ option.label }}</span>
            }
            @if (selectedOptions().length > maxChips()) {
              <span class="chip more">+{{ selectedOptions().length - maxChips() }}</span>
            }
          </span>
        } @else if (selectedOptions()[0]; as option) {
          <span class="label">
            @if (selectedTemplate(); as custom) {
              <ng-container *ngTemplateOutlet="custom.template; context: { $implicit: option }" />
            } @else {
              @if (option.icon) {
                <mk-icon [name]="option.icon" [size]="18" />
              }
              {{ option.label }}
            }
          </span>
        } @else {
          <span class="placeholder">{{ placeholder() || ('ui.choose' | t) }}</span>
        }
      </button>
      @if (clearable() && hasValue() && !isDisabled()) {
        <button type="button" class="mk-field-box__action" tabindex="-1" [attr.aria-label]="'ui.clear' | t" (click)="clear()">
          <mk-icon name="times" [size]="16" />
        </button>
      }
      <mk-icon class="caret" name="chevron-down" [size]="18" />
    </div>

    <ng-template #panel>
      <div class="mk-floating mk-listbox" [style.min-inline-size.px]="panelWidth()">
        @if (filter() || search()) {
          <div class="mk-listbox__search">
            <input
              #filterInput
              class="mk-input"
              type="search"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded="true"
              autocomplete="off"
              [attr.aria-controls]="listId"
              [attr.aria-activedescendant]="activeIndex() >= 0 ? optionId(activeIndex()) : null"
              [attr.aria-label]="'ui.search' | t"
              [placeholder]="'ui.search' | t"
              [value]="query()"
              (input)="onQuery($any($event.target).value)"
              (keydown)="onPanelKeydown($event)"
            />
          </div>
        }
        @if (virtual()) {
          <cdk-virtual-scroll-viewport class="mk-listbox__list" [itemSize]="rowHeight()" [style.block-size.px]="viewportHeight()" role="listbox" [id]="listId" [attr.aria-multiselectable]="multiple() || null">
            <ng-container *cdkVirtualFor="let row of rows(); trackBy: trackRow">
              <ng-container *ngTemplateOutlet="rowTpl; context: { $implicit: row }" />
            </ng-container>
          </cdk-virtual-scroll-viewport>
        } @else {
          <div class="mk-listbox__list" role="listbox" [id]="listId" [attr.aria-multiselectable]="multiple() || null" [attr.aria-busy]="loading() || null">
            @for (row of rows(); track $index) {
              <ng-container *ngTemplateOutlet="rowTpl; context: { $implicit: row }" />
            }
          </div>
        }
        @if (loading()) {
          <div class="mk-listbox__empty" role="status"><mk-spinner [size]="16" /> {{ 'ui.loading' | t }}</div>
        } @else if (!filtered().length) {
          <div class="mk-listbox__empty" role="status">{{ (query() ? 'ui.noMatches' : 'ui.noOptions') | t }}</div>
        }
      </div>
    </ng-template>

    <ng-template #rowTpl let-row>
      @if (row.kind === 'group') {
        <div class="mk-listbox__group" role="presentation">{{ row.label }}</div>
      } @else {
        <!-- Options are reached with aria-activedescendant from the trigger or the search box (APG combobox). -->
        <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
        <div
          class="mk-listbox__option"
          role="option"
          [id]="optionId(row.index)"
          [class.is-active]="row.index === activeIndex()"
          [attr.aria-selected]="isSelected(row.option)"
          [attr.aria-disabled]="row.option.disabled || null"
          (mousedown)="$event.preventDefault()"
          (click)="choose(row.index)"
          (mousemove)="activeIndex.set(row.index)"
        >
          @if (multiple()) {
            <span class="mk-listbox__box" [class.on]="isSelected(row.option)" aria-hidden="true">
              <svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
            </span>
          }
          @if (optionTemplate(); as custom) {
            <ng-container *ngTemplateOutlet="custom.template; context: { $implicit: row.option, selected: isSelected(row.option) }" />
          } @else {
            @if (row.option.icon) {
              <mk-icon [name]="row.option.icon" [size]="18" />
            }
            <span class="option-text">
              <span class="option-label">{{ row.option.label }}</span>
              @if (row.option.hint) {
                <span class="option-hint">{{ row.option.hint }}</span>
              }
            </span>
            @if (!multiple() && isSelected(row.option)) {
              <mk-icon class="mk-listbox__check" name="check" [size]="18" />
            }
          }
        </div>
      }
    </ng-template>
  `,
  styles: `
    :host { display: block; min-inline-size: 0; }
    .trigger-box { position: relative; cursor: pointer; }
    .trigger-box.open { border-color: var(--mk-primary); box-shadow: inset 0 0 0 calc(2px - var(--mk-field-border)) var(--mk-primary); }
    .trigger {
      flex: 1 1 auto;
      min-inline-size: 0;
      display: flex;
      align-items: center;
      align-self: stretch;
      padding: var(--mk-field-padding);
      padding-inline-end: 4px;
      border: 0;
      background: transparent;
      color: inherit;
      font: inherit;
      text-align: start;
      cursor: inherit;
      outline: none;
    }
    .trigger:disabled { cursor: default; }
    .label, .placeholder { display: inline-flex; align-items: center; gap: 8px; min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .placeholder { color: var(--mk-on-surface-variant); opacity: 0.85; }
    .chips { display: flex; flex-wrap: wrap; gap: 4px; min-inline-size: 0; margin-block: -4px; }
    .chip { padding: 2px 8px; border-radius: 999px; background: var(--mk-secondary-container); color: var(--mk-on-secondary-container); font: var(--mk-label-m); white-space: nowrap; }
    .caret { flex: none; margin-inline-end: 12px; color: var(--mk-on-surface-variant); pointer-events: none; transition: transform var(--mk-fast) var(--mk-ease-standard); }
    .open .caret { transform: rotate(180deg); }
    .option-text { display: flex; align-items: baseline; gap: 8px; min-inline-size: 0; flex: 1 1 auto; }
    .option-label { flex: 1 1 auto; min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .option-hint { flex: none; max-inline-size: 45%; font: var(--mk-body-s); color: var(--mk-on-surface-variant); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    :host-context([data-density='desktop']) .caret { margin-inline-end: 8px; }
  `,
})
export class MkSelect<T = unknown> extends ValueControl<T | T[] | null> {
  private readonly injector = inject(Injector);
  private readonly viewContainer = inject(ViewContainerRef);
  private readonly theme = inject(ThemeService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  readonly value = model<T | T[] | null>(null);
  readonly options = input<readonly SelectOption<T>[]>([]);
  readonly multiple = input(false, { transform: booleanAttribute });
  readonly filter = input(false, { transform: booleanAttribute });
  readonly clearable = input(false, { transform: booleanAttribute });
  readonly placeholder = input('');
  readonly inputId = input(uniqueId('mk-select'));
  readonly ariaLabel = input<string | null>(null);
  readonly maxChips = input(3);
  /** Compares values (default `===`). */
  readonly compareWith = input<(a: T, b: T) => boolean>((a, b) => a === b);
  /** Loads options from the server for what the user typed (debounced). */
  readonly search = input<((query: string) => Promise<readonly SelectOption<T>[]>) | null>(null);
  /** Labels for chosen values that are not in the current options (with `search`). */
  readonly selected = input<readonly SelectOption<T>[]>([]);
  readonly opened = output<void>();
  readonly closed = output<void>();

  protected readonly optionTemplate = contentChild(MkOptionTemplate);
  protected readonly selectedTemplate = contentChild(MkSelectedTemplate);
  private readonly panel = viewChild.required<TemplateRef<unknown>>('panel');
  private readonly trigger = viewChild.required<ElementRef<HTMLButtonElement>>('trigger');
  private readonly viewport = viewChild(CdkVirtualScrollViewport);

  readonly open = signal(false);
  protected readonly query = signal('');
  protected readonly activeIndex = signal(-1);
  protected readonly loading = signal(false);
  private readonly remote = signal<readonly SelectOption<T>[] | null>(null);
  /** Options once chosen, so their labels stay known while the list is filtered or reloaded. */
  private readonly known = signal<readonly SelectOption<T>[]>([]);
  protected readonly panelWidth = signal(200);
  protected readonly listId = uniqueId('mk-listbox');

  private overlay: OverlayRef | null = null;
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private searchSequence = 0;
  private typeahead = '';
  private typeaheadTimer: ReturnType<typeof setTimeout> | undefined;

  protected readonly rowHeight = computed(() => (this.theme.density() === 'desktop' ? 32 : 44));
  protected readonly filtered = computed<readonly SelectOption<T>[]>(() => {
    const remote = this.remote();
    if (this.search()) return remote ?? this.options();
    const query = this.query();
    return query ? this.options().filter((o) => matchesSearch(o, query)) : this.options();
  });
  protected readonly rows = computed<Row<T>[]>(() => {
    const rows: Row<T>[] = [];
    let group: string | undefined;
    this.filtered().forEach((option, index) => {
      if (option.group && option.group !== group) rows.push({ kind: 'group', label: option.group });
      group = option.group;
      rows.push({ kind: 'option', option, index });
    });
    return rows;
  });
  protected readonly virtual = computed(() => this.rows().length > VIRTUAL_FROM);
  protected readonly viewportHeight = computed(() => Math.min(this.rows().length, 8) * this.rowHeight() + 12);

  protected readonly values = computed<T[]>(() => {
    const value = this.value();
    if (this.multiple()) return Array.isArray(value) ? value : [];
    if (value === null || value === undefined) return this.options().some((o) => o.value === null) ? [null as T] : [];
    return [value as T];
  });
  protected readonly hasValue = computed(() => this.values().length > 0);
  readonly selectedOptions = computed<SelectOption<T>[]>(() => {
    const pool = [...this.options(), ...(this.remote() ?? []), ...this.selected(), ...this.known()];
    const compare = this.compareWith();
    return this.values().map((value) => pool.find((o) => compare(o.value, value)) ?? { value, label: String(value) });
  });

  constructor() {
    super();
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.searchTimer);
      this.overlay?.dispose();
    });
    // Keep the active option in view.
    effect(() => {
      const index = this.activeIndex();
      if (index < 0 || !this.open()) return;
      untracked(() => this.scrollToActive(index));
    });
  }

  protected optionId(index: number): string {
    return `${this.listId}-${index}`;
  }

  protected trackRow = (_: number, row: Row<T>) => (row.kind === 'group' ? `g:${row.label}` : row.index);

  isSelected(option: SelectOption<T>): boolean {
    const compare = this.compareWith();
    return this.values().some((v) => compare(option.value, v));
  }

  toggle(): void {
    if (this.open()) this.close();
    else this.show();
  }

  /** Opens the list; with `search`, `query` starts the search box with that text (typing on the closed select). */
  show(query = ''): void {
    if (this.open() || this.isDisabled()) return;
    const box = this.host.querySelector<HTMLElement>('.trigger-box')!;
    this.panelWidth.set(box.getBoundingClientRect().width);
    const strategy = createFlexibleConnectedPositionStrategy(this.injector, box).withPositions(BELOW_START).withViewportMargin(8).withPush(false);
    this.overlay?.dispose();
    this.overlay = createOverlayRef(this.injector, {
      positionStrategy: strategy,
      scrollStrategy: createRepositionScrollStrategy(this.injector),
      direction: this.theme.dir(),
    });
    this.overlay.attach(new TemplatePortal(this.panel(), this.viewContainer));
    this.overlay.outsidePointerEvents().subscribe((event) => {
      if (!box.contains(event.target as Node)) this.close(false);
    });
    this.open.set(true);
    const text = this.search() ? query : '';
    this.query.set(text);
    if (this.search()) this.runSearch(text);
    const selected = this.filtered().findIndex((o) => this.isSelected(o));
    this.activeIndex.set(selected >= 0 ? selected : firstEnabled(this.filtered(), 'first'));
    this.opened.emit();
    if (this.filter() || this.search()) {
      queueMicrotask(() => {
        const input = this.overlay?.overlayElement.querySelector<HTMLInputElement>('input');
        input?.focus();
        input?.setSelectionRange?.(text.length, text.length);
      });
    }
  }

  close(restoreFocus = true): void {
    if (!this.open() || !this.overlay) return;
    const overlay = this.overlay;
    this.open.set(false);
    leave([overlay.overlayElement.querySelector('.mk-floating')], '--mk-fast-exit', () => overlay.dispose());
    this.overlay = null;
    if (restoreFocus) this.trigger().nativeElement.focus({ preventScroll: true });
    else this.touch();
    this.closed.emit();
  }

  clear(): void {
    this.commit(this.multiple() ? [] : null);
    this.trigger().nativeElement.focus();
  }

  protected choose(index: number): void {
    const option = this.filtered()[index];
    if (!option || option.disabled) return;
    this.activeIndex.set(index);
    this.known.update((known) => [...known.filter((k) => !this.compareWith()(k.value, option.value)), option]);
    if (this.multiple()) {
      const compare = this.compareWith();
      const values = this.values();
      const next = this.isSelected(option) ? values.filter((v) => !compare(v, option.value)) : [...values, option.value];
      this.commit(next);
    } else {
      if (!this.isSelected(option)) this.commit(option.value);
      this.close();
    }
  }

  protected onTriggerKeydown(event: KeyboardEvent): void {
    if (this.open()) {
      this.onPanelKeydown(event);
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
      case 'Enter':
      case ' ':
        event.preventDefault();
        this.show();
        return;
      case 'Delete':
      case 'Backspace':
        if (this.clearable() && this.hasValue()) {
          event.preventDefault();
          this.clear();
        }
        return;
    }
    const printable = event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
    // With server search, typing on the closed select opens it and searches for what was typed
    // (a code typed straight into a line cell).
    if (this.search() && printable) {
      event.preventDefault();
      this.show(event.key);
      return;
    }
    // Typing on a closed single select jumps to the next match (APG select-only combobox).
    if (!this.multiple() && printable) {
      const index = this.typeaheadMatch(event.key);
      if (index >= 0 && !this.isSelected(this.options()[index])) this.commit(this.options()[index].value);
    }
  }

  protected onPanelKeydown(event: KeyboardEvent): void {
    const options = this.filtered();
    const active = this.activeIndex();
    const page = 8;
    switch (event.key) {
      case 'ArrowDown':
        this.activeIndex.set(moveIndex(options, active, 1));
        break;
      case 'ArrowUp':
        if (event.altKey) {
          if (active >= 0 && !this.multiple()) this.choose(active);
          else this.close();
          break;
        }
        this.activeIndex.set(moveIndex(options, active, -1));
        break;
      case 'PageDown':
        this.activeIndex.set(moveIndex(options, active, page));
        break;
      case 'PageUp':
        this.activeIndex.set(moveIndex(options, active, -page));
        break;
      case 'Home':
        if (this.filter() && event.target instanceof HTMLInputElement) return;
        this.activeIndex.set(firstEnabled(options, 'first'));
        break;
      case 'End':
        if (this.filter() && event.target instanceof HTMLInputElement) return;
        this.activeIndex.set(firstEnabled(options, 'last'));
        break;
      case 'Enter':
        if (active >= 0) this.choose(active);
        break;
      case ' ':
        if (event.target instanceof HTMLInputElement) return;
        if (active >= 0) this.choose(active);
        break;
      case 'Escape':
        event.stopPropagation();
        this.close();
        break;
      case 'Tab':
        this.close(false);
        return;
      default:
        if (!(event.target instanceof HTMLInputElement) && event.key.length === 1 && !event.ctrlKey && !event.metaKey) {
          const index = this.typeaheadMatch(event.key);
          if (index >= 0) this.activeIndex.set(index);
        }
        return;
    }
    event.preventDefault();
  }

  protected onQuery(text: string): void {
    this.query.set(text);
    if (this.search()) {
      clearTimeout(this.searchTimer);
      this.searchTimer = setTimeout(() => this.runSearch(text), 250);
    } else {
      this.activeIndex.set(firstEnabled(this.filtered(), 'first'));
    }
  }

  protected onBlur(event: FocusEvent): void {
    // While the list is open the control is still in use; closing it marks it touched.
    if (!this.open() && !this.host.contains(event.relatedTarget as Node)) this.touch();
  }

  private async runSearch(query: string): Promise<void> {
    const search = this.search();
    if (!search) return;
    const id = ++this.searchSequence;
    this.loading.set(true);
    try {
      const options = await search(query);
      if (id !== this.searchSequence) return;
      this.remote.set(options);
      this.activeIndex.set(firstEnabled(options, 'first'));
    } catch {
      if (id === this.searchSequence) this.remote.set([]);
    } finally {
      if (id === this.searchSequence) this.loading.set(false);
    }
  }

  private typeaheadMatch(key: string): number {
    clearTimeout(this.typeaheadTimer);
    this.typeahead += key;
    this.typeaheadTimer = setTimeout(() => (this.typeahead = ''), 600);
    const options = this.open() ? this.filtered() : this.options();
    const query = normalizeSearch(this.typeahead);
    const start = this.open() ? this.activeIndex() : options.findIndex((o) => this.isSelected(o));
    for (let i = 1; i <= options.length; i++) {
      const index = (start + i + options.length) % options.length;
      const option = options[index];
      if (!option.disabled && normalizeSearch(option.label).startsWith(query)) return index;
    }
    return -1;
  }

  private scrollToActive(index: number): void {
    const viewport = this.viewport();
    if (viewport) {
      const rowIndex = this.rows().findIndex((r) => r.kind === 'option' && r.index === index);
      const range = viewport.getRenderedRange();
      if (rowIndex < range.start + 1 || rowIndex > range.end - 2) viewport.scrollToIndex(Math.max(0, rowIndex - 3));
      return;
    }
    queueMicrotask(() => document.getElementById(this.optionId(index))?.scrollIntoView?.({ block: 'nearest' }));
  }

  protected override normalize(value: T | T[] | null): T | T[] | null {
    if (this.multiple()) return Array.isArray(value) ? value : value === null || value === undefined ? [] : [value as T];
    return value === undefined ? null : value;
  }
}
