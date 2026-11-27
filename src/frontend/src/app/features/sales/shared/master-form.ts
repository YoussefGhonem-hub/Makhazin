import { Signal, computed, inject, signal } from '@angular/core';
import type { FormGroup } from '@angular/forms';
import { isApiError } from '../../../core/api/api-error';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import type { ViewState } from '../../../shared/ui/state-switcher';
import type { SubmitStatus } from '../../../shared/ui/submit-button';
import { dirtyCounter } from '../../../shared/util/loadable';

export interface MasterFormOptions<T> {
  /** Reads the record (not called for a new one). */
  load: () => Promise<T>;
  /** Puts it into the form (and resets anything else the page shows). */
  apply: (value: T | null) => void;
  /** Saves (create or update with the row version) and returns what the server kept. */
  save: () => Promise<T>;
  /** After the first save of a new record (the page goes to its address). */
  created?: (value: T) => void | Promise<void>;
  /** Extra changes the form does not count (a lines array of the page). */
  extraDirty?: Signal<boolean>;
  savedKey?: string;
}

/** A master record screen's state (price list, discount rule, rep, customer profile): what loaded, the save bar, the conflict banner. */
export interface MasterForm<T> {
  readonly value: Signal<T | null>;
  readonly state: Signal<ViewState>;
  readonly loadError: Signal<string | null>;
  readonly status: Signal<SubmitStatus>;
  readonly saveError: Signal<string | null>;
  readonly failures: Signal<number>;
  readonly conflict: Signal<boolean>;
  readonly dirty: Signal<number>;
  load(isNew: boolean): Promise<void>;
  save(): Promise<boolean>;
  discard(): void;
  hasUnsavedChanges(): boolean;
  markPristine(): void;
}

/**
 * The load → edit → save flow of a master record on a reactive form: the changed-field count for the SaveBar, validation, field errors
 * from the server on their controls, the stale row version's reload banner, the toast. Call in an injection context.
 */
export function masterForm<T>(form: FormGroup, options: MasterFormOptions<T>): MasterForm<T> {
  const errors = inject(ErrorMessages);
  const notify = inject(Notify);
  const i18n = inject(I18n);
  const counter = dirtyCounter(form);
  const value = signal<T | null>(null);
  const loaded = signal(false);
  const loadError = signal<string | null>(null);
  const status = signal<SubmitStatus>('idle');
  const saveError = signal<string | null>(null);
  const failures = signal(0);
  const conflict = signal(false);
  const dirty = computed(() => counter.count() + (options.extraDirty?.() ? 1 : 0));

  return {
    value: value.asReadonly(),
    state: computed<ViewState>(() => (loadError() && !loaded() ? 'error' : loaded() ? 'content' : 'loading')),
    loadError: loadError.asReadonly(),
    status: status.asReadonly(),
    saveError: saveError.asReadonly(),
    failures: failures.asReadonly(),
    conflict: conflict.asReadonly(),
    dirty,
    async load(isNew: boolean) {
      loadError.set(null);
      conflict.set(false);
      try {
        const v = isNew ? null : await options.load();
        value.set(v);
        options.apply(v);
        counter.markPristine();
        loaded.set(true);
      } catch (failure) {
        loadError.set(errors.describe(failure));
      }
    },
    async save() {
      if (form.invalid) {
        form.markAllAsTouched();
        failures.update((n) => n + 1);
        saveError.set(i18n.t('errors.VALIDATION_FAILED'));
        return false;
      }
      status.set('loading');
      saveError.set(null);
      conflict.set(false);
      const wasNew = value() === null;
      try {
        const saved = await options.save();
        value.set(saved);
        status.set('success');
        setTimeout(() => status.set('idle'), 1200);
        notify.success(options.savedKey ?? 'sales.masters.saved');
        if (wasNew && options.created) {
          counter.markPristine();
          await options.created(saved);
        } else {
          options.apply(saved);
          counter.markPristine();
        }
        return true;
      } catch (failure) {
        status.set('idle');
        failures.update((n) => n + 1);
        if (isApiError(failure, 'CONCURRENCY_CONFLICT')) {
          conflict.set(true);
          return false;
        }
        if (applyServerErrors(form, failure)) saveError.set(i18n.t('errors.VALIDATION_FAILED'));
        else saveError.set(errors.describe(failure));
        return false;
      }
    },
    discard() {
      options.apply(value());
      counter.markPristine();
    },
    hasUnsavedChanges: () => dirty() > 0,
    markPristine: () => counter.markPristine(),
  };
}
