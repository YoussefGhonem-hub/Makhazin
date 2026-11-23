import { DestroyRef, Directive, ElementRef, booleanAttribute, computed, inject, input } from '@angular/core';
import { MkTooltip } from './tooltip';

export type ButtonVariant = 'filled' | 'tonal' | 'outlined' | 'text' | 'danger' | 'danger-text';
export type ButtonSize = 'md' | 'sm';

export { uniqueId } from './ids';

/**
 * A button (DESIGN §5): 44px pills on touch, 32px / 6px radius on desktop.
 * `loading` keeps the size, shows a spinner, sets `aria-busy` and ignores clicks.
 *
 * ```html
 * <button mkButton="filled" (click)="save()">Save</button>
 * <a mkButton="text" size="sm" routerLink="/x">Open</a>
 * ```
 * (The `.mk-btn*` classes in styles/_buttons.scss carry the look; this directive sets them.)
 */
@Directive({
  selector: 'button[mkButton], a[mkButton]',
  host: {
    '[class]': 'classes()',
    '[attr.aria-busy]': 'loading() || null',
    '[attr.aria-disabled]': 'loading() || null',
  },
})
export class MkButton {
  readonly mkButton = input<ButtonVariant | ''>('');
  readonly size = input<ButtonSize>('md');
  readonly block = input(false, { transform: booleanAttribute });
  readonly loading = input(false, { transform: booleanAttribute });

  protected readonly classes = computed(() => {
    const variant = this.mkButton() || 'text';
    const list = ['mk-btn', `mk-btn--${variant}`];
    if (this.size() === 'sm') list.push('mk-btn--sm');
    if (this.block()) list.push('mk-btn--block');
    if (this.loading()) list.push('mk-btn--loading');
    return list.join(' ');
  });

  constructor() {
    // A capturing listener runs before the page's own (click) handler on the same element, so a
    // busy button really ignores the click.
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const block = (event: Event) => {
      if (this.loading()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    element.addEventListener('click', block, { capture: true });
    inject(DestroyRef).onDestroy(() => element.removeEventListener('click', block, { capture: true }));
  }
}

/**
 * An icon-only button: a 48px target on touch, 32px square on desktop. The label is required: it
 * is the accessible name and the tooltip.
 *
 * ```html
 * <button mkIconButton label="Delete" (click)="remove()"><mk-icon name="trash" /></button>
 * ```
 */
@Directive({
  selector: 'button[mkIconButton], a[mkIconButton]',
  hostDirectives: [{ directive: MkTooltip, inputs: ['mkTooltip: label'] }],
  host: {
    class: 'mk-icon-btn',
    '[attr.aria-label]': 'label()',
    '[attr.aria-pressed]': 'pressed()',
  },
})
export class MkIconButton {
  readonly label = input.required<string>();
  /** For toggle buttons: true / false sets `aria-pressed`; null leaves it out. */
  readonly pressed = input<boolean | null>(null);
}
