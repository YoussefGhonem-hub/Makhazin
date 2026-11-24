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
  forwardRef,
  inject,
  input,
  model,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { NG_VALUE_ACCESSOR } from '@angular/forms';
import { TranslatePipe } from '../../core/i18n/pipes';
import { ThemeService } from '../../core/theme/theme.service';
import { uniqueId } from './ids';
import { ValueControl } from './control';
import { Icon } from './icon/icon';
import { leave } from './overlay-motion';
import { MkOptionTemplate, SelectOption, firstEnabled, matchesSearch, moveIndex } from './options';
import { BELOW_START } from './popover';
import { MkSpinner } from './spinner';

/** A barcode scanner types each character within this many milliseconds of the previous one. */
const SCAN_GAP_MS = 35;
/** The shortest code taken as a scan. */
const SCAN_MIN_LENGTH = 4;

/**
 * A text box with suggestions (WAI-ARIA APG combobox with list autocomplete): typing filters the
 * `options` or asks `search` (debounced); Down / Up move through the suggestions, Enter takes one,
 * Escape closes the list (a second Escape clears). The value is the chosen option's value; with
 * `freeText` the typed text is the value when nothing is chosen.
 *
 * ```html
 * <mk-autocomplete inputId="partner" formControlName="partnerId" [search]="findPartners" [selected]="partnerOption()" />
 * ```
 */
@Component({
  selector: 'mk-autocomplete',
  imports: [NgTemplateOutlet, Icon, TranslatePipe, MkSpinner],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => MkAutocomplete), multi: true }],
  host: { class: 'mk-autocomplete' },
  template: `
    <div class="mk-field-box box" [class.is-disabled]="isDisabled()" [class.is-invalid]="invalid()">
      <mk-icon class="lead" name="search" [size]="18" />
      <input
        #input
        class="mk-field-box__input"
        type="text"
        role="combobox"
        aria-autocomplete="list"
        autocomplete="off"
        [id]="inputId()"
        [value]="text()"
        [placeholder]="placeholder()"
        [disabled]="isDisabled()"
        [attr.aria-expanded]="open()"
        [attr.aria-controls]="open() ? listId : null"
        [attr.aria-activedescendant]="open() && activeIndex() >= 0 ? optionId(activeIndex()) : null"
        [attr.aria-label]="ariaLabel()"
        [attr.aria-describedby]="describedBy()"
        [attr.aria-invalid]="invalid() || null"
        (input)="onInput($any($event.target).value)"
        (keydown)="onKeydown($event)"
        (focus)="onFocus()"
        (blur)="onBlur()"
      />
      @if (loading()) {
        <mk-spinner [size]="16" class="busy" />
      }
      @if (text() && !isDisabled()) {
        <button type="button" class="mk-field-box__action" tabindex="-1" [attr.aria-label]="'ui.clear' | t" (mousedown)="$event.preventDefault()" (click)="clear()">
          <mk-icon name="times" [size]="16" />
        </button>
      }
    </div>

    <ng-template #panel>
      <div class="mk-floating mk-listbox" [style.min-inline-size.px]="panelWidth()">
        <div class="mk-listbox__list" role="listbox" [id]="listId" [attr.aria-label]="ariaLabel()">
          @for (option of suggestions(); track $index; let i = $index) {
            <!-- Options are reached with aria-activedescendant from the text box (APG combobox). -->
            <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
            <div
              class="mk-listbox__option"
              role="option"
              [id]="optionId(i)"
              [class.is-active]="i === activeIndex()"
              [attr.aria-selected]="i === activeIndex()"
              [attr.aria-disabled]="option.disabled || null"
              (mousedown)="$event.preventDefault()"
              (click)="choose(i)"
              (mousemove)="activeIndex.set(i)"
            >
              @if (optionTemplate(); as custom) {
                <ng-container *ngTemplateOutlet="custom.template; context: { $implicit: option, selected: false }" />
              } @else {
                @if (option.icon) {
                  <mk-icon [name]="option.icon" [size]="18" />
                }
                <span class="text">
                  <span>{{ option.label }}</span>
                  @if (option.hint) {
                    <span class="hint">{{ option.hint }}</span>
                  }
                </span>
              }
            </div>
          }
        </div>
        @if (!loading() && !suggestions().length) {
          <div class="mk-listbox__empty" role="status">{{ 'ui.noMatches' | t }}</div>
        }
      </div>
    </ng-template>
  `,
  styles: `
    :host { display: block; min-inline-size: 0; }
    .lead { margin-inline-start: 12px; color: var(--mk-on-surface-variant); flex: none; }
    .lead + input { padding-inline-start: 8px; }
    .busy { margin-inline-end: 8px; }
    .text { display: grid; min-inline-size: 0; }
    .hint { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
  `,
})
export class MkAutocomplete<T = unknown> extends ValueControl<T | string | null> {
  private readonly injector = inject(Injector);
  private readonly viewContainer = inject(ViewContainerRef);
  private readonly theme = inject(ThemeService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  readonly value = model<T | string | null>(null);
  readonly options = input<readonly SelectOption<T>[]>([]);
  readonly search = input<((query: string) => Promise<readonly SelectOption<T>[]>) | null>(null);
  /** The option for the current value, so its label shows (with `search`). */
  readonly selected = input<SelectOption<T> | null>(null);
  readonly freeText = input(false, { transform: booleanAttribute });
  /** Search only from this many characters. */
  readonly minLength = input(0);
  readonly placeholder = input('');
  readonly inputId = input(uniqueId('mk-autocomplete'));
  readonly ariaLabel = input<string | null>(null);
  /** The option the user took. */
  readonly optionSelected = output<SelectOption<T>>();
  /**
   * With `scanner`: Enter on typed text when no suggestion is active (a code typed in full), and any
   * Enter that ends a burst of fast keystrokes (a hardware barcode scanner types the code and presses
   * Enter within a few milliseconds per character) — never a suggestion then.
   */
  readonly textEnter = output<string>();
  /** Takes codes: typed or scanned text plus Enter emits `textEnter` (see above). */
  readonly scanner = input(false, { transform: booleanAttribute });

  protected readonly optionTemplate = contentChild(MkOptionTemplate);
  private readonly panel = viewChild.required<TemplateRef<unknown>>('panel');
  private readonly inputRef = viewChild.required<ElementRef<HTMLInputElement>>('input');

  readonly open = signal(false);
  protected readonly query = signal<string | null>(null);
  protected readonly activeIndex = signal(-1);
  protected readonly loading = signal(false);
  protected readonly panelWidth = signal(240);
  private readonly remote = signal<readonly SelectOption<T>[]>([]);
  private readonly chosen = signal<SelectOption<T> | null>(null);
  protected readonly listId = uniqueId('mk-suggestions');

  private overlay: OverlayRef | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sequence = 0;

  /** What the box shows: the typed text while searching, else the chosen option's label. */
  protected readonly text = computed(() => {
    const query = this.query();
    if (query !== null) return query;
    const value = this.value();
    if (value === null || value === undefined || value === '') return '';
    const option = [this.chosen(), this.selected(), ...this.options()].find((o) => o && o.value === value);
    return option?.label ?? (typeof value === 'string' ? value : '');
  });

  protected readonly suggestions = computed<readonly SelectOption<T>[]>(() => {
    if (this.search()) return this.remote();
    const query = this.query() ?? '';
    return this.options().filter((o) => matchesSearch(o, query)).slice(0, 50);
  });

  constructor() {
    super();
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.timer);
      this.overlay?.dispose();
    });
  }

  protected optionId(index: number): string {
    return `${this.listId}-${index}`;
  }

  protected onInput(text: string): void {
    this.query.set(text);
    if (this.freeText()) this.commit(text || null);
    else if (this.value() !== null) this.commit(null);
    if (text.length < this.minLength()) {
      this.hide();
      return;
    }
    if (this.search()) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.runSearch(text), 250);
    } else {
      this.activeIndex.set(-1);
    }
    this.show();
  }

  protected onFocus(): void {
    if (!this.search() && this.options().length && this.minLength() === 0 && !this.value()) this.show();
  }

  protected onBlur(): void {
    // A typed text that matches nothing is dropped unless free text is allowed.
    if (!this.freeText()) this.query.set(null);
    this.hide();
    this.touch();
  }

  /** Keystroke timing for the scanner burst: when the last key came and how many came fast. */
  private lastKeyAt = 0;
  private burst = 0;

  private trackKey(event: KeyboardEvent): void {
    if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
    const now = performance.now();
    this.burst = now - this.lastKeyAt < SCAN_GAP_MS ? this.burst + 1 : 1;
    this.lastKeyAt = now;
  }

  private scanned(): boolean {
    return this.scanner() && this.burst >= SCAN_MIN_LENGTH && performance.now() - this.lastKeyAt < SCAN_GAP_MS * 3;
  }

  /** Emits the typed text as entered (Enter with no suggestion chosen, or a scan). */
  private enterText(event: KeyboardEvent): boolean {
    const text = (this.query() ?? '').trim();
    if (!text) return false;
    clearTimeout(this.timer);
    this.sequence++;
    this.loading.set(false);
    this.hide();
    this.burst = 0;
    event.preventDefault();
    this.textEnter.emit(text);
    return true;
  }

  protected onKeydown(event: KeyboardEvent): void {
    const list = this.suggestions();
    this.trackKey(event);
    if (event.key === 'Enter' && this.scanned()) {
      this.enterText(event);
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
        if (!this.open()) {
          this.show();
          if (this.search() && !this.remote().length) this.runSearch(this.query() ?? '');
        }
        this.activeIndex.set(moveIndex(list, this.activeIndex(), 1));
        break;
      case 'ArrowUp':
        this.activeIndex.set(moveIndex(list, this.activeIndex() < 0 ? list.length : this.activeIndex(), -1));
        break;
      case 'Enter':
        if (!this.open() || this.activeIndex() < 0) {
          if (this.scanner()) this.enterText(event);
          return;
        }
        this.choose(this.activeIndex());
        break;
      case 'Escape':
        if (this.open()) {
          event.stopPropagation();
          this.hide();
        } else if (this.text()) this.clear();
        else return;
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  protected choose(index: number): void {
    const option = this.suggestions()[index];
    if (!option || option.disabled) return;
    this.chosen.set(option);
    this.query.set(null);
    this.commit(option.value);
    this.optionSelected.emit(option);
    this.hide();
  }

  clear(): void {
    this.query.set(null);
    this.chosen.set(null);
    this.commit(null);
    this.hide();
    this.inputRef().nativeElement.focus();
  }

  /** Takes an option found another way (a scanned code): it becomes the value and the box shows its label. */
  accept(option: SelectOption<T>): void {
    this.chosen.set(option);
    this.query.set(null);
    this.commit(option.value);
    this.hide();
  }

  /** Puts the focus in the text box and selects its text (ready for the next scan). */
  focus(): void {
    const input = this.inputRef().nativeElement;
    input.focus();
    input.select();
  }

  private show(): void {
    if (this.open()) return;
    const box = this.host.querySelector<HTMLElement>('.box')!;
    this.panelWidth.set(box.getBoundingClientRect().width);
    this.overlay = createOverlayRef(this.injector, {
      positionStrategy: createFlexibleConnectedPositionStrategy(this.injector, box).withPositions(BELOW_START).withViewportMargin(8),
      scrollStrategy: createRepositionScrollStrategy(this.injector),
      direction: this.theme.dir(),
    });
    this.overlay.attach(new TemplatePortal(this.panel(), this.viewContainer));
    this.overlay.outsidePointerEvents().subscribe((event) => {
      if (!box.contains(event.target as Node)) this.hide();
    });
    this.open.set(true);
  }

  private hide(): void {
    if (!this.open() || !this.overlay) return;
    const overlay = this.overlay;
    this.overlay = null;
    this.open.set(false);
    this.activeIndex.set(-1);
    leave([overlay.overlayElement.querySelector('.mk-floating')], '--mk-fast-exit', () => overlay.dispose());
  }

  private async runSearch(query: string): Promise<void> {
    const search = this.search();
    if (!search) return;
    const id = ++this.sequence;
    this.loading.set(true);
    try {
      const options = await search(query);
      if (id !== this.sequence) return;
      this.remote.set(options);
      this.activeIndex.set(options.length ? firstEnabled(options, 'first') : -1);
    } catch {
      if (id === this.sequence) this.remote.set([]);
    } finally {
      if (id === this.sequence) this.loading.set(false);
    }
  }
}
