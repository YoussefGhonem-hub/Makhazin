import { Injectable, inject } from '@angular/core';
import { Toaster } from '../../shared/ui/toast';
import { I18n, TranslateParams } from '../i18n/i18n.service';
import { ErrorMessages } from './error-messages';

/** Snackbars (shared/ui/toast.ts): short confirmations and request failures, all translated. */
@Injectable({ providedIn: 'root' })
export class Notify {
  private readonly toaster = inject(Toaster);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);

  success(key: string, params?: TranslateParams): void {
    this.toaster.show(this.i18n.t(key, params), { tone: 'success', life: 3500 });
  }

  info(key: string, params?: TranslateParams): void {
    this.toaster.show(this.i18n.t(key, params), { tone: 'info', life: 4000 });
  }

  error(error: unknown): void {
    this.toaster.show(this.errors.describe(error), { tone: 'error', life: 6000 });
  }
}
