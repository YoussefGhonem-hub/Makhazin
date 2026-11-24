import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { Wordmark } from '../../../shared/ui/brand';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Icon } from '../../../shared/ui/icon/icon';

/** Placeholder for the full-screen till (/pos/till); the POS module replaces it. */
@Component({
  selector: 'mk-till-page',
  imports: [RouterLink, TranslatePipe, Wordmark, EmptyState, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="bar">
      <mk-wordmark />
      <h1 class="title">{{ 'pos.till.title' | t }}</h1>
      <a class="mk-btn mk-btn--text" routerLink="/pos"><mk-icon name="arrow-left" [size]="18" />{{ 'pos.till.backToApp' | t }}</a>
    </header>
    <main class="body mk-enter">
      <mk-empty-state [title]="'pos.till.title' | t" [message]="'pos.till.placeholder' | t" />
    </main>
  `,
  styles: `
    :host { display: grid; grid-template-rows: auto 1fr; min-block-size: 100dvh; background: var(--mk-surface); color: var(--mk-on-surface); }
    .bar { display: flex; align-items: center; gap: 12px; padding: 12px 16px; border-block-end: 1px solid var(--mk-outline-variant); }
    .title { flex: 1; font: var(--mk-title-l); }
    .body { display: grid; place-items: center; padding: 24px 16px; }
  `,
})
export class TillPage {}
