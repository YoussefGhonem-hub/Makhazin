import { DestroyRef, Signal, computed, inject, signal } from '@angular/core';
import { AbstractControl, FormGroup } from '@angular/forms';
import { ErrorMessages } from '../../core/errors/error-messages';
import type { ViewState } from '../ui/state-switcher';

/**
 * Data a screen loads: the value, whether it is loading, the translated error, and the view state
 * for `<mk-state-switcher>`. A reload keeps the current value on screen (DESIGN §9).
 */
export interface Loadable<T> {
  readonly value: Signal<T | null>;
  readonly loading: Signal<boolean>;
  readonly error: Signal<string | null>;
  readonly state: Signal<ViewState>;
  load(): Promise<void>;
  set(value: T): void;
  update(fn: (value: T) => T): void;
}

export function loadable<T>(loader: () => Promise<T>, isEmpty: (value: T) => boolean = (v) => Array.isArray(v) && v.length === 0): Loadable<T> {
  const errors = inject(ErrorMessages);
  const value = signal<T | null>(null);
  const loading = signal(false);
  const error = signal<string | null>(null);
  let alive = true;
  inject(DestroyRef).onDestroy(() => (alive = false));
  const state = computed<ViewState>(() => {
    if (error() && value() === null) return 'error';
    const current = value();
    if (current === null) return 'loading';
    return isEmpty(current) ? 'empty' : 'content';
  });
  return {
    value: value.asReadonly(),
    loading: loading.asReadonly(),
    error: error.asReadonly(),
    state,
    async load() {
      loading.set(true);
      error.set(null);
      try {
        const result = await loader();
        if (alive) value.set(result);
      } catch (failure) {
        if (alive) error.set(errors.describe(failure));
      } finally {
        if (alive) loading.set(false);
      }
    },
    set: (v: T) => value.set(v),
    update: (fn: (v: T) => T) => {
      const current = value();
      if (current !== null) value.set(fn(current));
    },
  };
}

/**
 * How many fields of a form differ from the values it was loaded with (the SaveBar's "3 changes").
 * Call `markPristine()` after loading or saving.
 */
export function dirtyCounter(form: FormGroup): { count: Signal<number>; markPristine: () => void } {
  const count = signal(0);
  let base = snapshot(form);
  const recount = () => {
    const now = snapshot(form);
    count.set(Object.keys(now).filter((k) => JSON.stringify(now[k]) !== JSON.stringify(base[k])).length);
  };
  const subscription = form.valueChanges.subscribe(recount);
  inject(DestroyRef).onDestroy(() => subscription.unsubscribe());
  return {
    count: count.asReadonly(),
    markPristine: () => {
      base = snapshot(form);
      form.markAsPristine();
      count.set(0);
    },
  };
}

function snapshot(control: AbstractControl): Record<string, unknown> {
  return { ...(control as FormGroup).getRawValue() };
}
