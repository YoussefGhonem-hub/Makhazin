import { ChangeDetectionStrategy, Component, computed, effect, inject, input } from '@angular/core';
import { PageService } from '../../core/layout/page.service';
import { LayoutService } from '../../core/theme/layout.service';

/**
 * The frame of a screen inside the shell. On desktop it shows the title (headline S) and the
 * page's actions at the top of the canvas; on phones and tablets the top bar already carries the
 * title, so only the actions row remains. The content enters with a fade and a 12px rise.
 *
 * ```html
 * <mk-page [title]="'users.title' | t">
 *   <button mkActions class="mk-btn mk-btn--filled">…</button>
 *   …content
 * </mk-page>
 * ```
 */
@Component({
  selector: 'mk-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.wide]': 'width() === "wide"', '[class.narrow]': 'width() === "narrow"' },
  template: `
    <header class="head mk-enter" [class.no-title]="!showTitle()">
      @if (showTitle()) {
        <div class="titles">
          <h1 class="title">{{ title() }}</h1>
          @if (subtitle()) {
            <p class="subtitle">{{ subtitle() }}</p>
          }
        </div>
      } @else if (subtitle()) {
        <p class="subtitle">{{ subtitle() }}</p>
      }
      <div class="actions"><ng-content select="[mkActions]" /></div>
    </header>
    <div class="content mk-enter"><ng-content /></div>
  `,
  styles: `
    :host {
      display: block;
      padding: 16px 16px 24px;
      max-inline-size: 1280px;
      margin-inline: auto;
    }
    :host-context(.mk-canvas) { padding: 20px 24px 32px; }
    :host(.narrow) { max-inline-size: 760px; }
    :host(.wide) { max-inline-size: none; }
    .head {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 12px;
      margin-block-end: 16px;
    }
    .head.no-title .actions:empty { display: none; }
    .head.no-title:has(.actions:empty):not(:has(.subtitle)) { display: none; }
    .titles { flex: 1; min-inline-size: 0; }
    .title { font: var(--mk-headline-s); }
    .subtitle { font: var(--mk-body-m); color: var(--mk-on-surface-variant); margin-block-start: 2px; }
    .head.no-title .subtitle { flex: 1; }
    .actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-inline-start: auto; }
    .content { animation-delay: var(--mk-stagger-step); }
  `,
})
export class Page {
  private readonly page = inject(PageService);
  private readonly layout = inject(LayoutService);

  /** Replaces the route's title (for example the record's name). */
  readonly title = input<string | null>(null);
  readonly subtitle = input<string | null>(null);
  readonly width = input<'normal' | 'narrow' | 'wide'>('normal');

  protected readonly showTitle = computed(() => this.layout.desktop() && !!this.title());

  constructor() {
    effect(() => this.page.setTitle(this.title()));
  }
}
