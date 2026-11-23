import { DestroyRef, Directive, ElementRef, afterNextRender, booleanAttribute, computed, effect, inject, input } from '@angular/core';
import { NgControl } from '@angular/forms';
import { Field } from './form/field';

/**
 * A text input or textarea in the field look (DESIGN §5). Inside `<mk-field>` it is linked to the
 * hint or error (`aria-describedby`) and marked `aria-invalid` once the error shows.
 * `autosize` lets a textarea grow with its text (up to `maxRows`).
 *
 * ```html
 * <input mkInput id="email" type="email" formControlName="email" dir="ltr" />
 * <textarea mkInput autosize formControlName="notes"></textarea>
 * ```
 */
@Directive({
  selector: 'input[mkInput], textarea[mkInput]',
  host: {
    class: 'mk-input',
    '[attr.aria-describedby]': 'describedBy()',
    '[attr.aria-invalid]': 'invalid() || null',
    '(input)': 'resize()',
  },
})
export class MkInput {
  private readonly element = inject<ElementRef<HTMLInputElement | HTMLTextAreaElement>>(ElementRef).nativeElement;
  private readonly field = inject(Field, { optional: true });
  private readonly control = inject(NgControl, { optional: true, self: true });

  /** Textareas only: grow with the content. */
  readonly autosize = input(false, { transform: booleanAttribute });
  readonly maxRows = input(12);

  protected readonly describedBy = computed(() => this.field?.describedBy() ?? null);
  protected readonly invalid = computed(() => this.field?.invalid() ?? false);

  constructor() {
    effect(() => {
      if (this.autosize()) queueMicrotask(() => this.resize());
    });
    // A value written by the form (not typed) also resizes.
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const subscription = this.control?.valueChanges?.subscribe(() => queueMicrotask(() => this.resize()));
      destroyRef.onDestroy(() => subscription?.unsubscribe());
    });
  }

  protected resize(): void {
    if (!this.autosize() || !(this.element instanceof HTMLTextAreaElement)) return;
    const style = getComputedStyle(this.element);
    const line = parseFloat(style.lineHeight) || 20;
    const padding = parseFloat(style.paddingBlockStart) + parseFloat(style.paddingBlockEnd);
    this.element.style.blockSize = 'auto';
    const max = line * this.maxRows() + padding + 4;
    this.element.style.blockSize = `${Math.min(this.element.scrollHeight + 2, max)}px`;
    this.element.style.overflowY = this.element.scrollHeight + 2 > max ? 'auto' : 'hidden';
  }
}
