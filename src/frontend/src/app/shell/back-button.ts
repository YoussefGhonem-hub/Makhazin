import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { I18n } from '../core/i18n/i18n.service';
import { PageService } from '../core/layout/page.service';
import { Icon } from '../shared/ui/icon/icon';
import { Pressable } from '../shared/ui/pressable';

/**
 * The one Back button (DESIGN §7.5): a round white button with a rounded arrow that mirrors in
 * Arabic, always at the start of the top bar. With a `label` (desktop page header) it is a pill: the
 * arrow on a filled disc, then the section it returns to; under the mouse the pill tints and the
 * arrow leans back. It does what system Back does, so unsaved-changes guards still run.
 */
@Component({
  selector: 'mk-back-button',
  imports: [Icon, Pressable],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (label()) {
      <button type="button" class="pill" mkPressable pressedScale="0.95" [attr.aria-label]="aria()" (click)="page.goBack()">
        <span class="disc"><mk-icon class="arrow" name="arrow-left" [size]="18" /></span>
        <span class="text">{{ label() }}</span>
      </button>
    } @else {
      <button type="button" class="round" mkPressable pressedScale="0.88" [attr.aria-label]="aria()" (click)="page.goBack()">
        <mk-icon class="arrow" name="arrow-left" [size]="20" />
      </button>
    }
  `,
  styles: `
    :host { display: inline-flex; }
    button { border: 0; padding: 0; font: inherit; cursor: pointer; }
    .round {
      display: grid;
      place-items: center;
      inline-size: 40px;
      block-size: 40px;
      border-radius: 50%;
      background: var(--mk-surface-container-lowest);
      border: 1px solid var(--mk-outline-variant);
      color: var(--mk-on-surface);
      box-shadow: 0 4px 12px color-mix(in srgb, var(--mk-shadow) 6%, transparent);
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      block-size: 40px;
      padding-block: 5px;
      padding-inline: 5px 18px;
      border-radius: 20px;
      background: var(--mk-surface-container-low);
      border: 1px solid var(--mk-outline-variant);
      color: var(--mk-on-surface);
      transition: background-color var(--mk-fast) var(--mk-ease-enter), border-color var(--mk-fast) var(--mk-ease-enter),
        transform var(--mk-fast) var(--mk-ease-spring);
    }
    .pill:hover {
      background: color-mix(in srgb, var(--mk-primary) 8%, var(--mk-surface-container-low));
      border-color: color-mix(in srgb, var(--mk-primary) 50%, transparent);
    }
    .disc {
      display: grid;
      place-items: center;
      inline-size: 30px;
      block-size: 30px;
      border-radius: 50%;
      background: var(--mk-primary);
      color: var(--mk-on-primary);
    }
    .text {
      font: var(--mk-title-s);
      max-inline-size: 240px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .arrow {
      animation: arrow-in var(--mk-slow) var(--mk-ease-spring-bouncy) both;
      transition: translate var(--mk-fast) var(--mk-ease-spring);
    }
    .pill:hover .arrow { translate: -3px 0; }
    :host-context([dir='rtl']) .pill:hover .arrow { translate: 3px 0; }
    @keyframes arrow-in { from { opacity: 0; translate: 10px 0; } }
    :host-context([dir='rtl']) .arrow { animation-name: arrow-in-rtl; }
    @keyframes arrow-in-rtl { from { opacity: 0; translate: -10px 0; } }
    @media (prefers-reduced-motion: reduce) {
      .arrow { animation: none; }
      .pill:hover .arrow { translate: none; }
    }
  `,
})
export class BackButton {
  protected readonly page = inject(PageService);
  private readonly i18n = inject(I18n);

  readonly label = input<string | null>(null);

  protected readonly aria = computed(() => {
    const label = this.label();
    return label ? this.i18n.t('shell.backTo', { section: label }) : this.i18n.t('shell.back');
  });
}
