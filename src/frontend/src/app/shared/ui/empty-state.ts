import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/**
 * The empty-state picture (DESIGN §9): a ticket on a mint disc, drawn from theme colours so it
 * follows light and dark, and mirrored in Arabic (the stub sits on the reading-start side). The
 * stub carries a small box (Makhazin's accent) instead of Doctory's medical plus.
 */
@Component({
  selector: 'mk-empty-illustration',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true' },
  template: `
    <svg viewBox="0 0 160 120" [attr.width]="width()" [attr.height]="width() * 0.75">
      <circle class="disc" cx="80" cy="62" r="50" />
      <rect class="spark" x="136" y="22" width="8" height="8" rx="2" transform="rotate(45 140 26)" />
      <circle class="spark-fill" cx="24" cy="96" r="3" />
      <g transform="translate(80 64) rotate(-5.7) translate(-52 -32)">
        <path class="ticket"
          d="M10 0H29A7 7 0 0 0 43 0H94A10 10 0 0 1 104 10V54A10 10 0 0 1 94 64H43A7 7 0 0 0 29 64H10A10 10 0 0 1 0 54V10A10 10 0 0 1 10 0Z" />
        @for (y of dashes; track y) {
          <line class="perf" x1="36" [attr.y1]="y" x2="36" [attr.y2]="y + 4" />
        }
        <rect class="box" x="10" y="22" width="16" height="16" rx="3" />
        <path class="box-line" d="M10 28H26 M18 22V28" />
        <rect class="text-strong" x="48" y="16" width="42" height="9" rx="4.5" />
        <rect class="text" x="48" y="32" width="32" height="6" rx="3" />
        <rect class="text" x="48" y="44" width="38" height="6" rx="3" />
      </g>
    </svg>
  `,
  styles: `
    :host { display: inline-flex; }
    :host-context([dir='rtl']) svg { transform: scaleX(-1); }
    .disc { fill: var(--mk-primary-container); }
    .spark { fill: none; stroke: var(--mk-brand-accent); stroke-width: 2.5; }
    .spark-fill { fill: var(--mk-brand-accent); }
    .ticket { fill: var(--mk-surface-container-low); stroke: var(--mk-primary); stroke-width: 2; stroke-linejoin: round; }
    .perf { stroke: var(--mk-outline); stroke-width: 2; stroke-linecap: round; }
    .box { fill: var(--mk-brand-accent); }
    .box-line { stroke: var(--mk-surface-container-low); stroke-width: 2; stroke-linecap: round; }
    .text-strong { fill: var(--mk-primary); }
    .text { fill: var(--mk-outline-variant); }
  `,
})
export class EmptyIllustration {
  readonly width = input(160);
  protected readonly dashes = [12, 20, 28, 36, 44];
}

/**
 * An empty list or screen: illustration, title, message and the action that fills it — never
 * plain text alone (DESIGN §9). The parts enter one after another.
 */
@Component({
  selector: 'mk-empty-state',
  imports: [EmptyIllustration],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-empty-illustration class="mk-enter-item" style="--mk-i: 0" [width]="compact() ? 120 : 160" />
    <h2 class="title mk-enter-item" style="--mk-i: 1">{{ title() }}</h2>
    @if (message()) {
      <p class="message mk-enter-item" style="--mk-i: 2">{{ message() }}</p>
    }
    @if (actionLabel()) {
      <button type="button" class="mk-btn mk-btn--tonal mk-enter-item" style="--mk-i: 3" (click)="action.emit()">
        {{ actionLabel() }}
      </button>
    }
    <ng-content />
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      gap: 8px;
      padding: 32px 24px;
      max-inline-size: 360px;
      margin-inline: auto;
    }
    .title { font: var(--mk-title-m); font-weight: 600; margin-block-start: 12px; }
    .message { font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    button { margin-block-start: 12px; }
  `,
})
export class EmptyState {
  readonly title = input.required<string>();
  readonly message = input<string | null>(null);
  readonly actionLabel = input<string | null>(null);
  readonly compact = input(false);
  readonly action = output<void>();
}
