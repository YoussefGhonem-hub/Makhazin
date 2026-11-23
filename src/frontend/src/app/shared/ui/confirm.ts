import { ChangeDetectionStrategy, Component, Injectable, computed, inject, linkedSignal, signal } from '@angular/core';
import { TranslateParams } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { MkButton } from './button';
import { MkDialog, MkDialogFooter } from './dialog';

export interface ConfirmOptions {
  titleKey: string;
  messageKey?: string;
  params?: TranslateParams;
  acceptKey?: string;
  danger?: boolean;
}

interface PendingConfirm extends ConfirmOptions {
  resolve: (accepted: boolean) => void;
}

/** Asks before destructive or far-reaching actions: `if (await confirm.ask({ … })) …`. */
@Injectable({ providedIn: 'root' })
export class ConfirmService {
  readonly pending = signal<PendingConfirm | null>(null);

  ask(options: ConfirmOptions): Promise<boolean> {
    this.pending()?.resolve(false);
    return new Promise((resolve) => this.pending.set({ ...options, resolve }));
  }

  answer(accepted: boolean): void {
    const current = this.pending();
    this.pending.set(null);
    current?.resolve(accepted);
  }
}

/**
 * The confirmation dialog, placed once in the app root: an `alertdialog` whose first focus is
 * Cancel (the safe choice); Escape and the scrim cancel.
 */
@Component({
  selector: 'mk-confirm-host',
  imports: [MkDialog, MkDialogFooter, MkButton, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog
      role="alertdialog"
      width="28rem"
      [visible]="open()"
      (visibleChange)="!$event && confirm.answer(false)"
      [closable]="false"
      [header]="(shown()?.titleKey ?? '') | t: shown()?.params"
    >
      @if (shown()?.messageKey; as key) {
        <p class="message">{{ key | t: shown()?.params }}</p>
      }
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="confirm.answer(false)">{{ 'common.cancel' | t }}</button>
        <button type="button" [mkButton]="shown()?.danger ? 'danger' : 'filled'" (click)="confirm.answer(true)">
          {{ (shown()?.acceptKey ?? 'common.confirm') | t }}
        </button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `.message { margin: 0; font: var(--mk-body); color: var(--mk-on-surface-variant); }`,
})
export class ConfirmHost {
  protected readonly confirm = inject(ConfirmService);
  protected readonly open = computed(() => !!this.confirm.pending());
  /** The question on screen; kept while the dialog closes, so it does not empty during the exit. */
  protected readonly shown = linkedSignal<PendingConfirm | null, PendingConfirm | null>({
    source: this.confirm.pending,
    computation: (pending, previous) => pending ?? previous?.value ?? null,
  });
}
