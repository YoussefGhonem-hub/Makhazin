import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import type { CatalogItem } from '../../../../core/api/api-pos.types';
import { AmountPipe, TranslatePipe } from '../../../../core/i18n/pipes';
import { I18n } from '../../../../core/i18n/i18n.service';
import { MkIconButton } from '../../../../shared/ui/button';
import { EmptyState } from '../../../../shared/ui/empty-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Pressable } from '../../../../shared/ui/pressable';
import { TillData } from '../data/till-data';
import { withKeys } from '../help/shortcuts';
import { TillCart } from '../state/till-cart';
import { TillContext } from '../state/till-context';
import { TillSelling } from '../state/till-selling';
import { TillUi } from '../state/till-ui';

/** Looks like a code being scanned or typed (digits, a quantity prefix): the grid keeps its items rather than searching. */
function looksLikeCode(text: string): boolean {
  return /^[\d\s*xX×.,-]+$/.test(text);
}

/**
 * The counter's left side (DESIGN §10.3): the barcode box that keeps the focus (Enter adds the code; typing a name searches, Arabic folded),
 * and a grid of pressable item cards — the search results, else the items sold lately here, else the catalog's first items.
 */
@Component({
  selector: 'mk-till-catalog',
  imports: [MkIconButton, Icon, Pressable, EmptyState, TranslatePipe, AmountPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="scan" [class.is-error]="selling.message()?.tone === 'error'">
      <mk-icon name="scan-barcode" [size]="22" />
      <input
        #box
        id="till-barcode"
        class="box"
        type="text"
        autocomplete="off"
        spellcheck="false"
        dir="auto"
        data-testid="till-barcode"
        [attr.aria-label]="scanLabel()"
        [placeholder]="'pos.till.sell.scanPlaceholder' | t"
        [value]="text()"
        (input)="text.set($any($event.target).value)"
        (keydown.enter)="enter($event)"
      />
      @if (text()) {
        <button mkIconButton type="button" [label]="'pos.till.sell.clear' | t" (click)="clear()"><mk-icon name="times" /></button>
      }
    </div>
    <p class="msg" role="status" aria-live="polite">
      @if (selling.message(); as m) {
        {{ m.key | t: m.params }}
      }
    </p>
    <p class="caption">{{ caption() | t }}</p>
    @if (items().length === 0) {
      <mk-empty-state [compact]="true" [title]="'pos.till.sell.noItems' | t" [message]="'pos.till.sell.noItemsHint' | t" />
    } @else {
      <div class="grid" data-testid="till-items">
        @for (item of items(); track item.id; let i = $index) {
          <button
            type="button"
            class="card mk-enter-item"
            [style.--mk-i]="i"
            mkPressable
            [disabled]="item.salesBlocked"
            [attr.aria-label]="ctx.name(item)"
            (pressed)="pick(item)"
          >
            <span class="name" dir="auto">{{ ctx.name(item) }}</span>
            <span class="code"><bdi dir="ltr">{{ item.code }}</bdi></span>
            <span class="price">
              @if (price(item); as p) {
                <bdi dir="ltr">{{ p | mkAmount: ctx.currency() }}</bdi>
              }
              @if (item.isWeighed) {
                <span class="per"><mk-icon name="scale" [size]="14" />{{ 'pos.till.sell.perWeight' | t }}</span>
              }
            </span>
          </button>
        }
      </div>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 8px; min-block-size: 0; }
    .scan {
      display: flex; align-items: center; gap: 8px; padding: 0 8px 0 14px; min-block-size: 56px; border-radius: 16px;
      background: var(--mk-surface-container-lowest); border: 2px solid var(--mk-primary); color: var(--mk-primary);
    }
    .scan.is-error { border-color: var(--mk-error); }
    .box { flex: 1; min-inline-size: 0; border: 0; outline: none; background: transparent; font: var(--mk-title-l); color: var(--mk-on-surface); block-size: 52px; }
    .msg { margin: 0; min-block-size: 1.2em; font: var(--mk-body-m); color: var(--mk-error); }
    .caption { margin: 0; font: var(--mk-label-l); color: var(--mk-on-surface-variant); }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(9.5rem, 1fr)); gap: 8px; overflow-y: auto; padding-block-end: 8px; align-content: start; }
    .card {
      display: grid; align-content: space-between; gap: 4px; min-block-size: 96px; padding: 12px; text-align: start; cursor: pointer;
      border-radius: var(--mk-card-radius); border: 1px solid var(--mk-outline-variant); background: var(--mk-surface-container-lowest); color: var(--mk-on-surface);
      font: inherit;
    }
    .card:hover { background: var(--mk-surface-container-low); }
    .card:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .card:disabled { opacity: 0.5; cursor: default; }
    .name { font: var(--mk-title-s); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .code { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .price { display: flex; align-items: center; justify-content: space-between; gap: 4px; font: var(--mk-title-m); color: var(--mk-primary); }
    .per { display: inline-flex; align-items: center; gap: 2px; font: var(--mk-label-s); color: var(--mk-on-surface-variant); }
  `,
})
export class TillCatalog {
  protected readonly ctx = inject(TillContext);
  protected readonly selling = inject(TillSelling);
  private readonly data = inject(TillData);
  private readonly cart = inject(TillCart);
  private readonly ui = inject(TillUi);
  private readonly i18n = inject(I18n);
  private readonly box = viewChild.required<ElementRef<HTMLInputElement>>('box');

  readonly text = signal('');
  private readonly query = computed(() => {
    const text = this.text().trim();
    return text && !looksLikeCode(text) ? text : '';
  });
  protected readonly items = computed<CatalogItem[]>(() => {
    this.data.catalogVersion();
    const query = this.query();
    if (query) return this.data.search(query, 30);
    const recent = this.cart.recent().map((id) => this.data.item(id)).filter((i): i is CatalogItem => !!i && !i.salesBlocked);
    return recent.length ? recent.slice(0, 18) : this.data.browse(18);
  });
  protected readonly caption = computed(() => (this.query() ? 'pos.till.sell.results' : this.cart.recent().length ? 'pos.till.sell.recent' : 'pos.till.sell.catalog'));
  protected readonly scanLabel = computed(() => withKeys(this.i18n.t('pos.till.sell.scanLabel'), 'search'));

  constructor() {
    effect(() => {
      this.ui.focusRequest();
      untracked(() => setTimeout(() => this.focus(), 0));
    });
  }

  /** Puts the focus back in the barcode box (unless a dialog has it). */
  focus(select = false): void {
    if (this.ui.dialog()) return;
    const input = this.box().nativeElement;
    input.focus({ preventScroll: true });
    if (select) input.select();
  }

  clear(): void {
    this.text.set('');
    this.box().nativeElement.value = '';
    this.focus();
  }

  protected price(item: CatalogItem): number | null {
    return this.cart.listPrice(item.id);
  }

  protected enter(event: Event): void {
    // A hardware scan was already taken by [mkScanner] (it prevents the Enter).
    if (event.defaultPrevented) {
      this.clear();
      return;
    }
    event.preventDefault();
    const text = this.text().trim();
    if (!text) return;
    if (this.selling.enter(text)) {
      this.clear();
      return;
    }
    // A name typed: the only result is the item.
    const results = this.query() ? this.items() : [];
    if (results.length === 1) {
      this.selling.pick(results[0]);
      this.clear();
    }
  }

  protected pick(item: CatalogItem): void {
    this.selling.pick(item);
    if (this.query()) this.clear();
    else this.focus();
  }
}
