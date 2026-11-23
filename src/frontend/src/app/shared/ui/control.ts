import { Directive, ModelSignal, booleanAttribute, computed, inject, input, signal } from '@angular/core';
import { ControlValueAccessor } from '@angular/forms';
import { Field } from './form/field';

/**
 * The shared part of every `mk-` form control: a `value` model that works on its own
 * (`[(value)]`) and through Angular forms (ControlValueAccessor), a disabled state from either
 * side, and the ARIA links of the surrounding `<mk-field>` (label, hint or error, invalid).
 */
@Directive()
export abstract class ValueControl<T> implements ControlValueAccessor {
  abstract readonly value: ModelSignal<T>;

  /** Disables the control when used without a form (a form control's own state also counts). */
  readonly disabled = input(false, { transform: booleanAttribute });
  private readonly formDisabled = signal(false);
  readonly isDisabled = computed(() => this.disabled() || this.formDisabled());

  /** The `<mk-field>` around this control, if any. */
  protected readonly field = inject(Field, { optional: true });
  protected readonly describedBy = computed(() => this.field?.describedBy() ?? null);
  protected readonly labelledBy = computed(() => this.field?.labelId() ?? null);
  protected readonly invalid = computed(() => this.field?.invalid() ?? false);

  private changeFn: (value: T) => void = () => undefined;
  private touchedFn: () => void = () => undefined;

  writeValue(value: T): void {
    this.value.set(this.normalize(value));
  }

  registerOnChange(fn: (value: T) => void): void {
    this.changeFn = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.touchedFn = fn;
  }

  setDisabledState(disabled: boolean): void {
    this.formDisabled.set(disabled);
  }

  /** A value the user chose: updates the model and tells the form. */
  protected commit(value: T): void {
    this.value.set(value);
    this.changeFn(value);
  }

  protected touch(): void {
    this.touchedFn();
  }

  /** Turns what the form writes (often null) into the control's value type. */
  protected normalize(value: T): T {
    return value;
  }
}
