import { ChangeDetectionStrategy, Component, DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { WorkspaceApi } from '../core/api/api-workspace';
import type { components } from '../core/api/schema';
import { I18n } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/pipes';
import { MkIconButton } from '../shared/ui/button';
import { MkDialog } from '../shared/ui/dialog';
import { Icon } from '../shared/ui/icon/icon';
import type { IconName } from '../shared/ui/icon/icons.generated';
import { uniqueId } from '../shared/ui/ids';
import { normalizeSearch } from '../shared/ui/options';
import { MkSpinner } from '../shared/ui/spinner';
import { NavService } from './nav';

type SearchGroupDto = components['schemas']['SearchGroupDto'];

/** One row of the palette: a page of the menu or a record the server found. */
export interface PaletteItem {
  id: string;
  title: string;
  subtitle?: string | null;
  icon: IconName;
  route: string;
}

export interface PaletteGroup {
  label: string;
  items: PaletteItem[];
}

/** Opens and closes the command palette (Ctrl+K / ⌘K, or the search button). */
@Injectable({ providedIn: 'root' })
export class CommandPalette {
  readonly open = signal(false);

  toggle(): void {
    this.open.update((v) => !v);
  }
}

/** Ctrl+K or ⌘K (the browser's own shortcut is replaced only inside the app shell). */
export function isPaletteShortcut(event: KeyboardEvent): boolean {
  return (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (event.key === 'k' || event.key === 'K' || event.code === 'KeyK');
}

/**
 * The command palette (P4): one search box for the whole tenant — menu pages by name, and records
 * from GET /api/search (debounced, grouped by the server). A combobox with a listbox
 * (aria-activedescendant): Down / Up move, Enter opens, Escape closes.
 */
@Component({
  selector: 'mk-command-palette',
  imports: [MkDialog, Icon, MkSpinner, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onShortcut($event)' },
  template: `
    <mk-dialog [visible]="palette.open()" (visibleChange)="setOpen($event)" [ariaLabel]="'palette.title' | t" [closable]="false" width="36rem" styleClass="palette">
      <div class="box">
        <mk-icon name="search" [size]="20" />
        <input
          class="query"
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded="true"
          autocomplete="off"
          [id]="inputId"
          [attr.aria-controls]="listId"
          [attr.aria-activedescendant]="active() >= 0 ? optionId(active()) : null"
          [attr.aria-label]="'palette.title' | t"
          [placeholder]="'palette.placeholder' | t"
          [value]="query()"
          (input)="onQuery($any($event.target).value)"
          (keydown)="onKeydown($event)"
          dir="auto"
        />
        @if (loading()) {
          <mk-spinner [size]="18" />
        }
        <kbd class="hint" aria-hidden="true">Esc</kbd>
      </div>
      <div class="results" role="listbox" [id]="listId" [attr.aria-label]="'palette.results' | t">
        @for (group of groups(); track $index; let g = $index) {
          <div role="group" [attr.aria-labelledby]="listId + '-g' + g">
            <div class="group" role="presentation" [id]="listId + '-g' + g">{{ group.label }}</div>
            @for (item of group.items; track item.id + item.route) {
              <!-- Options are reached with aria-activedescendant from the search box (APG combobox). -->
              <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
              <div
                class="option"
                role="option"
                [id]="optionId(indexOf(item))"
                [class.is-active]="indexOf(item) === active()"
                [attr.aria-selected]="indexOf(item) === active()"
                (mousedown)="$event.preventDefault()"
                (mousemove)="active.set(indexOf(item))"
                (click)="go(item)"
              >
                <span class="icon" aria-hidden="true"><mk-icon [name]="item.icon" [size]="18" /></span>
                <span class="text">
                  <span class="title"><bdi>{{ item.title }}</bdi></span>
                  @if (item.subtitle) {
                    <span class="subtitle"><bdi>{{ item.subtitle }}</bdi></span>
                  }
                </span>
                <mk-icon class="enter" name="arrow-right" [size]="16" />
              </div>
            }
          </div>
        } @empty {
          <p class="empty" role="status">{{ (query().trim().length >= 2 && !loading() ? 'palette.noResults' : 'palette.hint') | t }}</p>
        }
      </div>
    </mk-dialog>
  `,
  styles: `
    .box { display: flex; align-items: center; gap: 10px; padding: 4px 4px 12px; border-block-end: 1px solid var(--mk-outline-variant); color: var(--mk-on-surface-variant); }
    .query { flex: 1 1 auto; min-inline-size: 0; border: 0; background: transparent; color: var(--mk-on-surface); font: var(--mk-title-m); font-weight: 400; outline: none; padding-block: 8px; }
    .query::placeholder { color: var(--mk-on-surface-variant); opacity: 0.8; }
    .hint { padding: 2px 6px; border: 1px solid var(--mk-outline-variant); border-radius: 4px; font: var(--mk-label-s); color: var(--mk-on-surface-variant); }
    .results { max-block-size: min(60vh, 460px); overflow-y: auto; padding-block: 8px; margin-inline: -8px; }
    .group { padding: 10px 12px 4px; font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    .option { display: flex; align-items: center; gap: 12px; min-block-size: 48px; padding-inline: 12px; border-radius: 10px; cursor: pointer; }
    .option.is-active { background: color-mix(in srgb, var(--mk-primary) 12%, transparent); }
    .icon { display: inline-grid; place-items: center; flex: none; inline-size: 32px; block-size: 32px; border-radius: 8px; background: var(--mk-surface-container-high); color: var(--mk-on-surface-variant); }
    .text { display: grid; flex: 1 1 auto; min-inline-size: 0; }
    .title { font: var(--mk-body); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .subtitle { font: var(--mk-body-s); color: var(--mk-on-surface-variant); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .enter { opacity: 0; color: var(--mk-primary); }
    .option.is-active .enter { opacity: 1; }
    .empty { margin: 0; padding: 24px 12px; text-align: center; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    :host-context([data-density='desktop']) .option { min-block-size: 40px; border-radius: 6px; }
  `,
})
export class CommandPaletteComponent {
  protected readonly palette = inject(CommandPalette);
  private readonly api = inject(WorkspaceApi);
  private readonly nav = inject(NavService);
  private readonly i18n = inject(I18n);
  private readonly router = inject(Router);

  protected readonly inputId = uniqueId('mk-palette');
  protected readonly listId = uniqueId('mk-palette-list');
  protected readonly query = signal('');
  protected readonly active = signal(0);
  protected readonly loading = signal(false);
  private readonly remote = signal<SearchGroupDto[]>([]);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sequence = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  /** Menu pages whose name matches (all of them while the box is empty). */
  private readonly pages = computed<PaletteItem[]>(() => {
    const q = normalizeSearch(this.query());
    const entries = this.nav.entries().map((e) => ({ id: e.id, title: this.i18n.t(e.labelKey), icon: e.icon, route: e.url }));
    return q ? entries.filter((e) => normalizeSearch(e.title).includes(q)) : entries;
  });

  readonly groups = computed<PaletteGroup[]>(() => {
    const groups: PaletteGroup[] = [];
    const ar = this.i18n.locale() === 'ar';
    for (const group of this.remote()) {
      if (group.hits.length) {
        groups.push({
          label: ar ? group.groupAr : group.groupEn,
          items: group.hits.map((h) => ({ id: h.id, title: h.title, subtitle: h.subtitle, icon: 'file-text' as IconName, route: h.route })),
        });
      }
    }
    const pages = this.pages();
    if (pages.length) groups.push({ label: this.i18n.t('palette.pages'), items: pages.slice(0, this.query().trim() ? 6 : 12) });
    return groups;
  });

  private readonly flat = computed(() => this.groups().flatMap((g) => g.items));

  protected indexOf(item: PaletteItem): number {
    return this.flat().indexOf(item);
  }

  protected optionId(index: number): string {
    return `${this.listId}-${index}`;
  }

  protected onShortcut(event: KeyboardEvent): void {
    if (!isPaletteShortcut(event)) return;
    event.preventDefault();
    this.setOpen(!this.palette.open());
  }

  protected setOpen(open: boolean): void {
    this.palette.open.set(open);
    if (open) {
      this.query.set('');
      this.remote.set([]);
      this.active.set(0);
    }
  }

  protected onQuery(text: string): void {
    this.query.set(text);
    this.active.set(0);
    clearTimeout(this.timer);
    const q = text.trim();
    if (q.length < 2) {
      this.sequence++;
      this.remote.set([]);
      this.loading.set(false);
      return;
    }
    this.timer = setTimeout(() => void this.search(q), 250);
  }

  private async search(q: string): Promise<void> {
    const id = ++this.sequence;
    this.loading.set(true);
    try {
      const groups = await this.api.search(q, 6);
      if (id !== this.sequence) return;
      this.remote.set(groups);
      this.active.set(0);
    } catch {
      if (id === this.sequence) this.remote.set([]);
    } finally {
      if (id === this.sequence) this.loading.set(false);
    }
  }

  protected onKeydown(event: KeyboardEvent): void {
    const count = this.flat().length;
    switch (event.key) {
      case 'ArrowDown':
        this.active.set(count ? (this.active() + 1) % count : 0);
        break;
      case 'ArrowUp':
        this.active.set(count ? (this.active() - 1 + count) % count : 0);
        break;
      case 'Home':
        if (!event.ctrlKey) return;
        this.active.set(0);
        break;
      case 'End':
        if (!event.ctrlKey) return;
        this.active.set(Math.max(0, count - 1));
        break;
      case 'Enter': {
        const item = this.flat()[this.active()];
        if (item) this.go(item);
        break;
      }
      default:
        return;
    }
    event.preventDefault();
    queueMicrotask(() => document.getElementById(this.optionId(this.active()))?.scrollIntoView?.({ block: 'nearest' }));
  }

  protected go(item: PaletteItem): void {
    this.palette.open.set(false);
    void this.router.navigateByUrl(item.route);
  }
}

/** The search button in the header (opens the palette; on touch there is no keyboard shortcut). */
@Component({
  selector: 'mk-search-button',
  imports: [MkIconButton, Icon, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" mkIconButton [label]="'palette.open' | t" aria-haspopup="dialog" [attr.aria-keyshortcuts]="'Control+K Meta+K'" (click)="palette.toggle()">
      <mk-icon name="search" />
    </button>
  `,
  styles: `:host { display: inline-flex; }`,
})
export class SearchButton {
  protected readonly palette = inject(CommandPalette);
}
