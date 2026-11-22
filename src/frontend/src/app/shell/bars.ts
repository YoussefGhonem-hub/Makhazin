import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { I18n } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/pipes';
import { PageService } from '../core/layout/page.service';
import { Wordmark } from '../shared/ui/brand';
import { BackButton } from './back-button';
import { HeaderActions } from './header-actions';
import { QuickSettings } from './quick-settings';

/**
 * The desktop page header (DESIGN §7.5): 48px, above the canvas and level with the top of the side
 * menu. Back (a pill naming the section it returns to) at the start; the branch picker and quick
 * settings at the end. Menu roots have no Back.
 */
@Component({
  selector: 'mk-page-header',
  imports: [BackButton, QuickSettings, HeaderActions],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="start">
      @if (backLabel(); as label) {
        <mk-back-button [label]="label" animate.enter="back-in" animate.leave="mk-state-leave" />
      }
    </div>
    <mk-header-actions />
    <mk-quick-settings [showBranch]="true" />
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      block-size: 48px;
      margin-block: 12px 4px;
      padding-inline: 12px 8px;
      gap: 10px;
      flex: none;
    }
    .start { flex: 1; display: grid; min-inline-size: 0; }
    .start > * { grid-area: 1 / 1; justify-self: start; }
    .back-in { animation: back-in var(--mk-normal) var(--mk-ease-spring) both; transform-origin: var(--origin, left) center; }
    :host-context([dir='rtl']) .back-in { --origin: right; }
    @keyframes back-in { from { opacity: 0; transform: scale(0.85); } }
    @media (prefers-reduced-motion: reduce) {
      @keyframes back-in { from { opacity: 0; } }
    }
  `,
})
export class PageHeader {
  private readonly page = inject(PageService);
  private readonly i18n = inject(I18n);
  readonly root = input(false);

  protected readonly backLabel = computed(() => {
    const back = this.page.back();
    return !this.root() && back ? this.i18n.t(back.labelKey) : null;
  });
}

/**
 * The phone and tablet top bar: flat, the page colour, Back (or the mark on menu roots) at the start,
 * the title aligned to the start, quick settings at the end.
 */
@Component({
  selector: 'mk-top-bar',
  imports: [BackButton, QuickSettings, HeaderActions, Wordmark, RouterLink, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (showBack()) {
      <mk-back-button />
    } @else {
      <a class="mark" routerLink="/" [attr.aria-label]="'nav.dashboard' | t"><mk-wordmark mark /></a>
    }
    <h1 class="title">{{ page.title() }}</h1>
    <mk-header-actions />
    <mk-quick-settings />
  `,
  styles: `
    :host {
      position: sticky;
      inset-block-start: 0;
      z-index: 10;
      display: flex;
      align-items: center;
      gap: 12px;
      min-block-size: 56px;
      padding-block: calc(env(safe-area-inset-top, 0px) + 8px) 8px;
      padding-inline: 12px 4px;
      background: var(--mk-surface);
    }
    mk-header-actions { margin-inline-end: -4px; }
    .mark {
      display: grid;
      place-items: center;
      inline-size: 40px;
      block-size: 40px;
      border-radius: 50%;
      background: var(--mk-surface-container-lowest);
      font-size: 20px;
      text-decoration: none;
    }
    .title {
      flex: 1;
      min-inline-size: 0;
      font: var(--mk-title-l);
      line-height: 1.3;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  `,
})
export class TopBar {
  protected readonly page = inject(PageService);
  readonly root = input(false);

  protected readonly showBack = computed(() => !this.root() && !!this.page.back());
}
