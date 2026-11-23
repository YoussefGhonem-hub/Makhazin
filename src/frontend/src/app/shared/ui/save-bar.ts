import { ChangeDetectionStrategy, Component, HostListener, input, output } from '@angular/core';
import { TranslatePipe } from '../../core/i18n/pipes';
import { Shake } from './shake';
import { SubmitButton, SubmitStatus } from './submit-button';

/**
 * "3 changes not saved · Discard · Save" (DESIGN §9). Slides up from the bottom while there are
 * unsaved changes, sits above the phone's bottom bar, and shakes once when a save fails
 * (`failures` grows). Ctrl/⌘+S saves while it is shown.
 */
@Component({
  selector: 'mk-save-bar',
  imports: [SubmitButton, TranslatePipe, Shake],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (visible()) {
      <div class="bar" role="region" [attr.aria-label]="'saveBar.region' | t" animate.enter="bar-enter" animate.leave="bar-leave">
        <div class="inner" [mkShake]="failures()">
          @if (error()) {
            <p class="error" aria-live="assertive">{{ error() }}</p>
          }
          <div class="row">
            <span class="label" aria-live="polite">
              {{ status() === 'success' ? ('saveBar.saved' | t) : (label() ?? ('saveBar.unsaved' | t: { count: dirty() })) }}
            </span>
            <button type="button" class="mk-btn mk-btn--text" [disabled]="status() !== 'idle'" (click)="discard.emit()">
              {{ discardLabel() ?? ('common.discard' | t) }}
            </button>
            <mk-submit-button type="button" [status]="status()" (pressed)="save.emit()">
              {{ saveLabel() ?? ('common.save' | t) }}
            </mk-submit-button>
          </div>
        </div>
      </div>
    }
  `,
  styles: `
    :host {
      position: sticky;
      inset-block-end: 0;
      display: block;
      z-index: 5;
      margin-block-start: 16px;
    }
    .bar {
      background: var(--mk-raised);
      border-block-start: 1px solid var(--mk-outline-variant);
      box-shadow: 0 -6px 18px color-mix(in srgb, var(--mk-shadow) 10%, transparent);
      padding: 12px 16px;
      padding-block-end: calc(12px + var(--mk-save-bar-offset, 0px));
      border-start-start-radius: var(--mk-card-radius);
      border-start-end-radius: var(--mk-card-radius);
    }
    .row { display: flex; align-items: center; gap: 8px; }
    .label { flex: 1; font: var(--mk-title-s); min-inline-size: 0; }
    .error { color: var(--mk-error); font: var(--mk-body-m); margin-block-end: 8px; }
    .bar-enter { animation: bar-in var(--mk-normal) var(--mk-ease-enter) both; }
    .bar-leave { animation: bar-out var(--mk-normal-exit) var(--mk-ease-exit) both; }
    @keyframes bar-in { from { opacity: 0; transform: translateY(40%); } }
    @keyframes bar-out { to { opacity: 0; transform: translateY(40%); } }
    @media (prefers-reduced-motion: reduce) {
      @keyframes bar-in { from { opacity: 0; } }
      @keyframes bar-out { to { opacity: 0; } }
    }
  `,
})
export class SaveBar {
  readonly visible = input(false);
  readonly dirty = input(0);
  readonly status = input<SubmitStatus>('idle');
  readonly error = input<string | null>(null);
  readonly failures = input(0);
  readonly label = input<string | null>(null);
  readonly saveLabel = input<string | null>(null);
  readonly discardLabel = input<string | null>(null);
  readonly save = output<void>();
  readonly discard = output<void>();

  @HostListener('document:keydown', ['$event'])
  protected onKey(event: KeyboardEvent): void {
    if (this.visible() && this.status() === 'idle' && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      this.save.emit();
    }
  }
}
