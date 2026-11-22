import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { Icon } from './icon/icon';
import type { IconName } from './icon/icons.generated';

export type StatusLayoutTone = 'neutral' | 'warning' | 'error';

/**
 * Full-screen status pages (no access, subscription suspended…), DESIGN §9: an icon in a disc, a
 * title, a message, optional details, then the actions. Centred, at most 480px wide, staggered in.
 */
@Component({
  selector: 'mk-status-layout',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.data-tone]': 'tone()' },
  template: `
    <div class="column">
      <span class="disc mk-enter-item" style="--mk-i: 0"><mk-icon [name]="icon()" [size]="40" /></span>
      <h1 class="title mk-enter-item" style="--mk-i: 1">{{ title() }}</h1>
      @if (message()) {
        <p class="message mk-enter-item" style="--mk-i: 2">{{ message() }}</p>
      }
      <div class="details mk-enter-item" style="--mk-i: 3"><ng-content /></div>
      <div class="actions mk-enter-item" style="--mk-i: 4"><ng-content select="[mkActions]" /></div>
    </div>
  `,
  styles: `
    :host {
      display: grid;
      place-items: center;
      min-block-size: 100%;
      padding: 24px;
      --disc: var(--mk-primary-container);
      --on-disc: var(--mk-on-primary-container);
    }
    :host([data-tone='warning']) { --disc: var(--mk-tertiary-container); --on-disc: var(--mk-on-tertiary-container); }
    :host([data-tone='error']) { --disc: var(--mk-error-container); --on-disc: var(--mk-on-error-container); }
    .column {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      text-align: center;
      inline-size: min(480px, 100%);
    }
    .disc {
      align-self: center;
      display: grid;
      place-items: center;
      inline-size: 80px;
      block-size: 80px;
      border-radius: 50%;
      background: var(--disc);
      color: var(--on-disc);
    }
    .title { font: var(--mk-headline-s); margin-block-start: 20px; }
    .message { font: var(--mk-body-l); color: var(--mk-on-surface-variant); margin-block-start: 8px; }
    .details:not(:empty) { margin-block-start: 24px; }
    .actions { display: grid; gap: 12px; margin-block-start: 32px; }
    .actions:empty { display: none; }
  `,
})
export class StatusLayout {
  readonly icon = input.required<IconName>();
  readonly title = input.required<string>();
  readonly message = input<string | null>(null);
  readonly tone = input<StatusLayoutTone>('neutral');
}
