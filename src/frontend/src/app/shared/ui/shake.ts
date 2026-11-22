import { Directive, ElementRef, effect, inject, input } from '@angular/core';

/**
 * Shakes the element sideways once whenever `mkShake` changes to a new non-zero value, for example a
 * failure counter (wrong credentials, a failed save). With reduced motion it stays still
 * (styles/_motion.scss).
 */
@Directive({
  selector: '[mkShake]',
  host: { '(animationend)': 'onEnd($event)' },
})
export class Shake {
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  readonly mkShake = input<number | null | undefined>(0);

  constructor() {
    let last: number | null | undefined = undefined;
    effect(() => {
      const value = this.mkShake();
      if (last !== undefined && value && value !== last) {
        this.element.classList.remove('mk-shake');
        // Restart the animation even if a shake is still running.
        void this.element.offsetWidth;
        this.element.classList.add('mk-shake');
      }
      last = value;
    });
  }

  protected onEnd(event: AnimationEvent): void {
    if (event.animationName === 'mk-shake') {
      this.element.classList.remove('mk-shake');
    }
  }
}
