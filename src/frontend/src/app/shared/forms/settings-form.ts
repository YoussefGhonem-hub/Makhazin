import { ChangeDetectionStrategy, Component, Signal, computed, inject, input, signal } from '@angular/core';
import { FormGroup } from '@angular/forms';
import { ApiError, isApiError } from '../../core/api/api-error';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { MkButton } from '../ui/button';
import { FormLayout } from '../ui/form/form-layout';
import { Icon } from '../ui/icon/icon';
import { Page } from '../ui/page';
import { SaveBar } from '../ui/save-bar';
import { Skeleton } from '../ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../ui/state-switcher';
import type { SubmitStatus } from '../ui/submit-button';
import { dirtyCounter } from '../util/loadable';
import { warnBeforeUnload } from './unsaved-changes';

export interface SettingsFormOptions<T> {
  /** Reads the settings (`GET /api/sales/settings`). */
  load: () => Promise<T>;
  /** Puts them into the form (a `form.reset(...)` with the form's shape). */
  apply: (value: T) => void;
  /** Saves the form (`PUT …` with the row version) and returns what the server kept. */
  save: () => Promise<T>;
  /** Whether the user may change them (else the form is read-only and no save bar shows). */
  canEdit?: () => boolean;
  /** The toast after a save (default `settingsPage.saved`). */
  savedKey?: string;
}

/** A settings screen's state: what loaded, the save bar, the conflict banner. */
export interface SettingsForm<T> {
  readonly value: Signal<T | null>;
  readonly state: Signal<ViewState>;
  readonly loadError: Signal<string | null>;
  readonly status: Signal<SubmitStatus>;
  readonly saveError: Signal<string | null>;
  readonly failures: Signal<number>;
  readonly dirty: Signal<number>;
  readonly conflict: Signal<boolean>;
  readonly editable: Signal<boolean>;
  load(): Promise<void>;
  save(): Promise<boolean>;
  discard(): void;
  hasUnsavedChanges(): boolean;
}

/**
 * The load → edit → save flow of a settings screen, on top of a reactive form: loads, counts the
 * changed fields for the SaveBar, validates, saves (field errors from the server go onto their
 * controls; a stale row version shows the reload banner), discards, and warns before leaving with
 * unsaved changes (the route adds `canDeactivate: [unsavedChangesGuard]`; the tab's close is asked
 * here). Call in an injection context and show it with `<mk-settings-page [settings]="settings">`.
 *
 * ```ts
 * protected readonly form = inject(FormBuilder).nonNullable.group({ creditCheck: ['Block'], … });
 * protected readonly settings = settingsForm(this.form, {
 *   load: () => this.api.settings(),
 *   apply: (s) => this.form.reset({ creditCheck: s.creditCheck, … }),
 *   save: () => this.api.saveSettings({ ...this.form.getRawValue(), rowVersion: this.settings.value()?.rowVersion }),
 *   canEdit: () => this.session.can('sa.setup.edit', 'sales'),
 * });
 * hasUnsavedChanges = () => this.settings.hasUnsavedChanges();
 * ```
 */
export function settingsForm<T>(form: FormGroup, options: SettingsFormOptions<T>): SettingsForm<T> {
  const errors = inject(ErrorMessages);
  const notify = inject(Notify);
  const i18n = inject(I18n);
  const counter = dirtyCounter(form);
  const value = signal<T | null>(null);
  const loadError = signal<string | null>(null);
  const status = signal<SubmitStatus>('idle');
  const saveError = signal<string | null>(null);
  const failures = signal(0);
  const conflict = signal(false);
  const editable = computed(() => options.canEdit?.() ?? true);
  const state = computed<ViewState>(() => (loadError() && value() === null ? 'error' : value() === null ? 'loading' : 'content'));

  const apply = (next: T) => {
    value.set(next);
    options.apply(next);
    if (editable()) form.enable({ emitEvent: false });
    else form.disable({ emitEvent: false });
    counter.markPristine();
  };

  const result: SettingsForm<T> = {
    value: value.asReadonly(),
    state,
    loadError: loadError.asReadonly(),
    status: status.asReadonly(),
    saveError: saveError.asReadonly(),
    failures: failures.asReadonly(),
    dirty: counter.count,
    conflict: conflict.asReadonly(),
    editable,
    async load() {
      loadError.set(null);
      conflict.set(false);
      try {
        apply(await options.load());
      } catch (failure) {
        loadError.set(errors.describe(failure));
      }
    },
    async save() {
      if (!editable()) return true;
      saveError.set(null);
      if (form.invalid) {
        form.markAllAsTouched();
        failures.update((n) => n + 1);
        saveError.set(i18n.t('errors.VALIDATION_FAILED'));
        return false;
      }
      status.set('loading');
      conflict.set(false);
      try {
        apply(await options.save());
        status.set('success');
        setTimeout(() => status.set('idle'), 1200);
        notify.success(options.savedKey ?? 'settingsPage.saved');
        return true;
      } catch (failure) {
        status.set('idle');
        failures.update((n) => n + 1);
        if (isApiError(failure, 'CONCURRENCY_CONFLICT')) {
          conflict.set(true);
          saveError.set(errors.describe(failure));
        } else if (applyServerErrors(form, ApiError.from(failure))) {
          saveError.set(i18n.t('errors.VALIDATION_FAILED'));
        } else {
          saveError.set(errors.describe(failure));
        }
        return false;
      }
    },
    discard() {
      const current = value();
      if (current !== null) apply(current);
      saveError.set(null);
    },
    hasUnsavedChanges: () => editable() && counter.count() > 0,
  };
  warnBeforeUnload(() => result.hasUnsavedChanges());
  // After the component's other fields exist (the loader usually reads an injected API).
  queueMicrotask(() => void result.load());
  return result;
}

/**
 * The frame of a module's settings screen (`/sales/settings`): the page title and actions, a
 * skeleton while loading, the reload banner after a conflicting save, the form sections stacked
 * (`<mk-form-section>` children), and the SaveBar while there are changes (Ctrl+S saves).
 *
 * ```html
 * <mk-settings-page [settings]="settings" [title]="'sales.settings.title' | t">
 *   <form [formGroup]="form" mkEnterNext><mk-form-section [title]="…">…</mk-form-section></form>
 * </mk-settings-page>
 * ```
 */
@Component({
  selector: 'mk-settings-page',
  imports: [Page, FormLayout, SaveBar, StateSwitcher, StateTemplate, Skeleton, MkButton, Icon, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()" [subtitle]="subtitle()" [width]="width()">
      <ng-container ngProjectAs="[mkActions]"><ng-content select="[mkSettingsActions]" /></ng-container>
      <mk-state-switcher [state]="settings().state()" [errorMessage]="settings().loadError()" (retry)="settings().load()">
        <ng-template mkState="loading">
          <div class="skeleton" aria-hidden="true">
            <mk-skeleton height="180px" radius="18px" />
            <mk-skeleton height="140px" radius="18px" />
          </div>
        </ng-template>
        <ng-template mkState="content">
          <mk-form-layout>
            @if (settings().conflict()) {
              <div class="banner" role="alert">
                <mk-icon name="exclamation-triangle" [size]="18" />
                <span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
                <button type="button" mkButton="text" size="sm" (click)="settings().load()">{{ 'common.reload' | t }}</button>
              </div>
            }
            @if (!settings().editable()) {
              <p class="readonly"><mk-icon name="lock" [size]="16" />{{ 'settingsPage.readOnly' | t }}</p>
            }
            <ng-content />
          </mk-form-layout>
        </ng-template>
      </mk-state-switcher>
      <mk-save-bar
        [visible]="settings().editable() && (settings().dirty() > 0 || settings().status() !== 'idle')"
        [dirty]="settings().dirty()"
        [status]="settings().status()"
        [error]="settings().saveError()"
        [failures]="settings().failures()"
        (save)="settings().save()"
        (discard)="settings().discard()"
      />
    </mk-page>
  `,
  styles: `
    :host { display: block; }
    .skeleton { display: grid; gap: 16px; max-inline-size: 880px; }
    .banner { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: var(--mk-field-radius); background: var(--mk-danger); color: var(--mk-on-danger); font: var(--mk-body-m); }
    .banner span { flex: 1; }
    .readonly { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
  `,
})
export class SettingsPage {
  readonly settings = input.required<SettingsForm<unknown>>();
  readonly title = input<string | null>(null);
  readonly subtitle = input<string | null>(null);
  readonly width = input<'normal' | 'narrow' | 'wide'>('normal');
}
