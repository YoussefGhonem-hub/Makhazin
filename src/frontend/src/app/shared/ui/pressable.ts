import { Directive, ElementRef, booleanAttribute, inject, input, numberAttribute, output, signal } from '@angular/core';

/**
 * Pressed feedback for custom surfaces (cards, tiles, nav items), DESIGN §9: the element scales to
 * `pressedScale` within 100 ms of the pointer landing and springs back on release (with reduced
 * motion it dims instead). On a non-button element it becomes a button for screen readers and the
 * keyboard (Enter / Space) with the 2px focus ring.
 *
 * ```html
 * <div class="card" mkPressable (pressed)="open()" aria-label="…">…</div>
 * ```
 */
@Directive({
  selector: '[mkPressable]',
  host: {
    class: 'mk-pressable',
    '[class.is-pressed]': 'down()',
    '[class.is-disabled]': 'disabled()',
    '[style.--mk-pressed-scale]': 'pressedScale()',
    '[attr.role]': 'native ? null : "button"',
    '[attr.tabindex]': 'native ? null : disabled() ? -1 : 0',
    '[attr.aria-disabled]': 'disabled() || null',
    '(pointerdown)': 'onDown($event)',
    '(pointerup)': 'down.set(false)',
    '(pointerleave)': 'down.set(false)',
    '(pointercancel)': 'down.set(false)',
    '(click)': 'onClick($event)',
    '(keydown)': 'onKey($event)',
  },
})
export class Pressable {
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly native = ['BUTTON', 'A', 'INPUT'].includes(this.element.tagName);

  readonly pressedScale = input(0.97, { transform: numberAttribute });
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly pressed = output<Event>();

  protected readonly down = signal(false);

  protected onDown(event: PointerEvent): void {
    if (!this.disabled() && event.button === 0) {
      this.down.set(true);
    }
  }

  protected onClick(event: Event): void {
    if (this.disabled()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    this.pressed.emit(event);
  }

  protected onKey(event: KeyboardEvent): void {
    if (this.native || this.disabled()) {
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.element.click();
    }
  }
}
